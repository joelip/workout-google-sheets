import { drive as createDrive, type drive_v3 } from 'googleapis/build/src/apis/drive/index.js';
import { sheets as createSheets, type sheets_v4 } from 'googleapis/build/src/apis/sheets/index.js';
import { OAuth2Client } from 'google-auth-library';

export interface SheetInfo {
  id: string;
  name: string;
  url: string;
}

export interface SheetCellData {
  value: string;
  note: string;
  hasFill: boolean;
}

export type SheetCellValue = string | number | boolean;
export type SheetValues = SheetCellValue[][];

export interface WorkoutSheetCell {
  cell: string;
  plan: string;
  commentThreads: string[][];
}

type CommentAnchor = {
  anchorId: string;
  range: sheets_v4.Schema$GridRange;
};

type CommentThread = {
  anchorId?: string;
  headPost?: { content?: string };
  replies?: { content?: string }[];
};

// The pinned googleapis schema predates native Sheets comments.
type SpreadsheetWithComments = {
  commentsViewMode?: string;
  comments?: CommentThread[];
  sheets?: (sheets_v4.Schema$Sheet & { commentAnchors?: CommentAnchor[] })[];
};

const INCLUDE_COMMENTS = 'COMMENTS_VIEW_MODE_INCLUDED';

function isWhiteColor(color?: sheets_v4.Schema$Color | null): boolean {
  if (!color) {
    return false;
  }

  const red = color.red ?? 0;
  const green = color.green ?? 0;
  const blue = color.blue ?? 0;

  return red >= 0.98 && green >= 0.98 && blue >= 0.98;
}

function hasNonWhiteStyleFill(style?: sheets_v4.Schema$ColorStyle | null): boolean {
  if (!style) {
    return false;
  }

  if (style.themeColor && !style.rgbColor) {
    return true;
  }

  return !isWhiteColor(style.rgbColor);
}

function detectCellFill(cell: sheets_v4.Schema$CellData): boolean {
  if (hasNonWhiteStyleFill(cell.userEnteredFormat?.backgroundColorStyle)) {
    return true;
  }

  if (cell.userEnteredFormat?.backgroundColor && !isWhiteColor(cell.userEnteredFormat.backgroundColor)) {
    return true;
  }

  if (hasNonWhiteStyleFill(cell.effectiveFormat?.backgroundColorStyle)) {
    return true;
  }

  if (cell.effectiveFormat?.backgroundColor && !isWhiteColor(cell.effectiveFormat.backgroundColor)) {
    return true;
  }

  return false;
}

export class GoogleSheetsClient {
  private sheets: sheets_v4.Sheets;
  private drive: drive_v3.Drive;

  constructor(auth: OAuth2Client) {
    this.sheets = createSheets({ version: 'v4', auth });
    this.drive = createDrive({ version: 'v3', auth });
  }

  async findSheetByOwnerAndTitle(ownerEmail: string, title: string): Promise<SheetInfo | null> {
    try {
      const query = `name='${title}' and '${ownerEmail}' in owners and mimeType='application/vnd.google-apps.spreadsheet'`;
      
      const response = await this.drive.files.list({
        q: query,
        fields: 'files(id, name, webViewLink)',
      });

      const files = response.data.files;
      if (!files || files.length === 0) {
        return null;
      }

      const file = files[0];
      if (!file) {
        return null;
      }
      return {
        id: file.id!,
        name: file.name!,
        url: file.webViewLink!,
      };
    } catch (error) {
      throw new Error(`Error searching for sheet: ${error}`);
    }
  }

  private async fetchCellRange(spreadsheetId: string, range: string): Promise<sheets_v4.Schema$ValueRange> {
    try {
      const response = await this.sheets.spreadsheets.values.get({
        spreadsheetId,
        range,
      });

      return response.data as sheets_v4.Schema$ValueRange;
    } catch (error) {
      throw new Error(`Error getting cell range ${range}: ${error}`);
    }
  }

  async getCellRange(spreadsheetId: string, range: string): Promise<SheetValues> {
    const responseData = await this.fetchCellRange(spreadsheetId, range);
    return (responseData.values as SheetValues | undefined) || [];
  }

  async getCellRangeResponseData(spreadsheetId: string, range: string): Promise<sheets_v4.Schema$ValueRange> {
    return this.fetchCellRange(spreadsheetId, range);
  }

  async getWorkoutRowWithComments(
    spreadsheetId: string,
    range: string,
    row: number
  ): Promise<{ sheetId: number; sheetTitle: string; workoutWeek: string; cells: WorkoutSheetCell[] }> {
    const params = {
      spreadsheetId,
      ranges: [range.replace(/B(?=\d+:E\d+$)/i, 'A')],
      commentsViewMode: INCLUDE_COMMENTS,
      fields: 'commentsViewMode,comments(anchorId,headPost(content),replies(content)),'
        + 'sheets(properties(sheetId,title),commentAnchors,data(startRow,startColumn,rowData(values(formattedValue))))',
    };
    const { data } = await this.sheets.spreadsheets.get(params);
    const response: SpreadsheetWithComments = data;
    if (response.commentsViewMode !== INCLUDE_COMMENTS) {
      throw new Error('Google Sheets did not confirm that cell comments were included.');
    }

    const [sheet] = response.sheets ?? [];
    const sheetId = sheet?.properties?.sheetId;
    const sheetTitle = sheet?.properties?.title;
    if (response.sheets?.length !== 1 || sheetId == null || !sheetTitle) {
      throw new Error(`Unable to identify the sheet tab for ${range}.`);
    }

    const grid = sheet?.data?.[0];
    const rowIndex = row - 1;
    const values = grid?.rowData?.[rowIndex - (grid.startRow ?? 0)]?.values ?? [];
    const cells = ['B', 'C', 'D', 'E'].map((column, index): WorkoutSheetCell => {
      const columnIndex = index + 1;
      const ids = new Set((sheet?.commentAnchors ?? [])
        .filter(({ range: anchor }) =>
          anchor.sheetId === sheetId
          && (anchor.startRowIndex ?? 0) === rowIndex
          && anchor.endRowIndex === rowIndex + 1
          && (anchor.startColumnIndex ?? 0) === columnIndex
          && anchor.endColumnIndex === columnIndex + 1
        )
        .map(({ anchorId }) => anchorId));
      const commentThreads = (response.comments ?? [])
        .filter(({ anchorId }) => anchorId && ids.has(anchorId))
        .map(({ headPost, replies }) => [headPost, ...(replies ?? [])].flatMap(post =>
          post?.content ? [post.content] : []
        ));

      return {
        cell: `${column}${row}`,
        plan: values[columnIndex - (grid?.startColumn ?? 0)]?.formattedValue ?? '',
        commentThreads,
      };
    });

    const workoutWeek = values[0]?.formattedValue?.trim() ?? '';
    return { sheetId, sheetTitle, workoutWeek, cells };
  }

  async getSheetMetadata(spreadsheetId: string): Promise<sheets_v4.Schema$Spreadsheet> {
    try {
      const response = await this.sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'properties,sheets.properties',
      });

      return response.data as sheets_v4.Schema$Spreadsheet;
    } catch (error) {
      throw new Error(`Error getting sheet metadata: ${error}`);
    }
  }

  async getCellDataRange(spreadsheetId: string, range: string): Promise<SheetCellData[][]> {
    try {
      const response = await this.sheets.spreadsheets.get({
        spreadsheetId,
        ranges: [range],
        includeGridData: true,
        fields: 'sheets(data(rowData(values(formattedValue,note,userEnteredFormat(backgroundColor,backgroundColorStyle),effectiveFormat(backgroundColor,backgroundColorStyle)))))',
      });

      const rowData = response.data.sheets?.[0]?.data?.[0]?.rowData || [];
      return rowData.map((row) =>
        (row.values || []).map((cell) => ({
          value: cell.formattedValue || '',
          note: cell.note || '',
          hasFill: detectCellFill(cell),
        }))
      );
    } catch (error) {
      throw new Error(`Error getting cell data range ${range}: ${error}`);
    }
  }
}
