export interface PageGeometry {
  top: number;
  height: number;
}

export interface IndexedPageGeometry extends PageGeometry {
  pageIndex: number;
}

function validPage(page: PageGeometry): boolean {
  return (
    Number.isFinite(page.top) && Number.isFinite(page.height) && page.height > 0
  );
}

/** Map a viewport position to the same relative point on another PDF page. */
export function calculatePageAnchoredScrollTop(
  sourceScrollTop: number,
  sourcePage: PageGeometry,
  targetPage: PageGeometry,
): number {
  if (!validPage(targetPage)) return 0;
  if (!Number.isFinite(sourceScrollTop) || !validPage(sourcePage)) {
    return Math.max(0, targetPage.top);
  }
  const progress = Math.max(
    0,
    Math.min(1, (sourceScrollTop - sourcePage.top) / sourcePage.height),
  );
  return Math.max(0, targetPage.top + progress * targetPage.height);
}

function usablePages(pages: IndexedPageGeometry[]): IndexedPageGeometry[] {
  return pages.filter(
    (page) =>
      validPage(page) &&
      Number.isInteger(page.pageIndex) &&
      page.pageIndex >= 0,
  );
}

/**
 * Continuous page coordinate at the viewport top: page index + progress.
 * Include the following inter-page gap in each page's span, so crossing a gap
 * does not introduce a jump. Geometry, rather than delayed PDF.js view state,
 * determines which page contains the viewport top.
 */
export function scrollTopToPageCoordinate(
  scrollTop: number,
  pages: IndexedPageGeometry[],
): number | null {
  if (!Number.isFinite(scrollTop)) return null;
  const valid = usablePages(pages);
  if (!valid.length) return null;
  let i = 0;
  while (i + 1 < valid.length && valid[i + 1].top <= scrollTop) i++;
  const page = valid[i];
  const next = valid[i + 1];
  const span = next && next.top > page.top ? next.top - page.top : page.height;
  return (
    page.pageIndex + Math.max(0, Math.min(1, (scrollTop - page.top) / span))
  );
}

export function pageCoordinateToScrollTop(
  coordinate: number,
  pages: IndexedPageGeometry[],
  maxScrollTop: number,
): number | null {
  if (
    !Number.isFinite(coordinate) ||
    !Number.isFinite(maxScrollTop) ||
    maxScrollTop < 0
  )
    return null;
  const valid = usablePages(pages);
  if (!valid.length) return null;
  const first = valid[0];
  const last = valid[valid.length - 1];
  const bounded = Math.max(
    first.pageIndex,
    Math.min(last.pageIndex + 1, coordinate),
  );
  const index = Math.min(last.pageIndex, Math.floor(bounded));
  const i = valid.findIndex((page) => page.pageIndex === index);
  if (i < 0) return null;
  const page = valid[i];
  const next = valid[i + 1];
  const span = next && next.top > page.top ? next.top - page.top : page.height;
  const top = page.top + (bounded - page.pageIndex) * span;
  return Math.max(0, Math.min(maxScrollTop, top));
}

/** Offset is always right minus left; reversing direction subtracts it. */
export function mapPageCoordinate(
  coordinate: number,
  rightMinusLeft: number,
  sourceSide: "left" | "right",
): number | null {
  if (!Number.isFinite(coordinate) || !Number.isFinite(rightMinusLeft))
    return null;
  return (
    coordinate + (sourceSide === "left" ? rightMinusLeft : -rightMinusLeft)
  );
}

/** Keep both panes in the same display mode without replacing their page. */
export function copyDisplaySettings(source: any, target: any): any {
  const result = target ? { ...target } : {};
  if (!source) return result;
  if (source.scale !== undefined) result.scale = source.scale;
  if (Number.isInteger(source.scrollMode))
    result.scrollMode = source.scrollMode;
  if (Number.isInteger(source.spreadMode))
    result.spreadMode = source.spreadMode;
  return result;
}
