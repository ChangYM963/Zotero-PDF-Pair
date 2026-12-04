import { assert } from "chai";
import {
  calculatePageAnchoredScrollTop,
  copyDisplaySettings,
  scrollTopToPageCoordinate,
  pageCoordinateToScrollTop,
  mapPageCoordinate,
} from "../src/utils/pageSync";

describe("pageSync", function () {
  it("maps the same relative position across different page heights", function () {
    assert.equal(
      calculatePageAnchoredScrollTop(
        600,
        { top: 100, height: 1000 },
        { top: 200, height: 800 },
      ),
      600,
    );
  });

  it("clamps positions to the page", function () {
    assert.equal(
      calculatePageAnchoredScrollTop(
        2000,
        { top: 100, height: 1000 },
        { top: 300, height: 500 },
      ),
      800,
    );
  });

  it("copies scale and layout while preserving the target page", function () {
    assert.deepEqual(
      copyDisplaySettings(
        { pageIndex: 1, scale: "page-width", scrollMode: 0, spreadMode: 1 },
        { pageIndex: 8, top: 42, scale: 1.25 },
      ),
      {
        pageIndex: 8,
        top: 42,
        scale: "page-width",
        scrollMode: 0,
        spreadMode: 1,
      },
    );
  });
});

describe("calibrated page-coordinate synchronization", function () {
  const source = [
    { pageIndex: 0, top: 10, height: 1000 },
    { pageIndex: 1, top: 1030, height: 800 },
    { pageIndex: 2, top: 1850, height: 600 },
  ];
  const target = [
    { pageIndex: 0, top: 8, height: 500 },
    { pageIndex: 1, top: 518, height: 900 },
    { pageIndex: 2, top: 1438, height: 700 },
  ];

  it("uses the viewport top's actual page and includes its trailing gap", function () {
    assert.closeTo(scrollTopToPageCoordinate(1440, source)!, 1.5, 1e-10);
    assert.closeTo(pageCoordinateToScrollTop(1.5, target, 3000)!, 978, 1e-10);
    assert.closeTo(
      scrollTopToPageCoordinate(1020, source)!,
      1010 / 1020,
      1e-10,
    );
    assert.equal(scrollTopToPageCoordinate(1030, source), 1);
  });

  it("maps calibrated correspondence in both directions without accumulated drift", function () {
    const left = scrollTopToPageCoordinate(520, source)!;
    const right = scrollTopToPageCoordinate(978, target)!;
    const offset = right - left;
    assert.closeTo(offset, 1, 1e-10);
    assert.closeTo(mapPageCoordinate(left, offset, "left")!, right, 1e-10);
    assert.closeTo(mapPageCoordinate(right, offset, "right")!, left, 1e-10);
    let coordinate = left;
    for (let i = 0; i < 100; i++) {
      coordinate = mapPageCoordinate(
        mapPageCoordinate(coordinate, offset, "left")!,
        offset,
        "right",
      )!;
    }
    assert.closeTo(coordinate, left, 1e-10);
  });

  it("clamps the destination at both document ends and leaves the offset unchanged", function () {
    assert.equal(pageCoordinateToScrollTop(-100, target, 1500), 8);
    assert.equal(pageCoordinateToScrollTop(100, target, 1500), 1500);
    assert.equal(pageCoordinateToScrollTop(2.9, target, 0), 0);
    assert.equal(mapPageCoordinate(0.25, 2, "right"), -1.75);
  });

  it("rejects non-finite coordinates and unavailable page geometry", function () {
    assert.isNull(scrollTopToPageCoordinate(NaN, source));
    assert.isNull(scrollTopToPageCoordinate(10, []));
    assert.isNull(
      scrollTopToPageCoordinate(10, [{ pageIndex: 0, top: 0, height: NaN }]),
    );
    assert.isNull(pageCoordinateToScrollTop(Infinity, target, 1000));
    assert.isNull(pageCoordinateToScrollTop(1, target, NaN));
    assert.isNull(mapPageCoordinate(1, Infinity, "left"));
    assert.equal(
      calculatePageAnchoredScrollTop(
        10,
        { top: 0, height: 100 },
        { top: NaN, height: 100 },
      ),
      0,
    );
    assert.equal(
      calculatePageAnchoredScrollTop(
        NaN,
        { top: 0, height: 100 },
        { top: 50, height: 100 },
      ),
      50,
    );
  });

  it("round-trips positions across mixed-size pages and page gaps", function () {
    for (const scrollTop of [10, 520, 1020, 1030, 1440, 1840, 1850, 2150]) {
      const coordinate = scrollTopToPageCoordinate(scrollTop, source)!;
      const mapped = pageCoordinateToScrollTop(coordinate, target, 3000)!;
      const back = scrollTopToPageCoordinate(mapped, target)!;
      assert.closeTo(
        pageCoordinateToScrollTop(back, source, 3000)!,
        scrollTop,
        1e-8,
      );
    }
  });
});
