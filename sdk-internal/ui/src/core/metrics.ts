/**
 * Geometry from DESIGN.md that NSH takes as numbers rather than classes:
 * table rows and columns, measured in points. The only file of the library
 * with literal sizes besides the generated theme.
 */

/** DESIGN.md "List row": table header 34, body cells 38. */
export const TABLE_HEADER_HEIGHT = 34;
export const TABLE_ROW_HEIGHT = 38;
/** Body text of a table cell (DESIGN.md "Body"). */
export const TABLE_FONT_SIZE = 14;

/** Column widths a `DataTable` column can ask for. */
export const COLUMN_WIDTH = {
  xs: 72,
  sm: 112,
  md: 160,
  lg: 240,
  xl: 320,
} as const;

/** The width of one action a list row reveals when swiped (iOS's 74 to 80
 * points, Material's 72 to 80). */
export const SWIPE_ACTION_WIDTH = 76;

/** The fling, in points per second, that opens or closes a swiped row
 * whatever the distance; slower, the row stays open past half its actions. */
export const SWIPE_FLING_VELOCITY = 600;

/** How near the newest message, in points, a conversation's reader counts
 * as at the bottom: the thread then follows new messages and a streaming
 * reply. */
export const CHAT_FOLLOW_THRESHOLD = 48;

/** The tallest a composer's text grows before it scrolls, in points: about
 * seven lines. */
export const COMPOSER_MAX_HEIGHT = 168;
