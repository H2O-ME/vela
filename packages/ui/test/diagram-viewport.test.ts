import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampDiagramScale,
  fitDiagramToViewport,
  panDiagram,
  zoomDiagramAtPoint,
} from "../src/lib/diagramViewport.js";

/**
 * 图表视口换算的纯函数测试（语义照 ZCode diagramViewport）：
 * 缩放锚点不动、平移只是位移、fit 夹到工作区并居中。
 */
describe("diagramViewport", () => {
  it("clampDiagramScale bounds scale to [0.25, 4] and repairs non-finite", () => {
    assert.equal(clampDiagramScale(0.1), 0.25);
    assert.equal(clampDiagramScale(9), 4);
    assert.equal(clampDiagramScale(1.5), 1.5);
    assert.equal(clampDiagramScale(Number.NaN), 1);
  });

  it("zoomDiagramAtPoint keeps the anchor point fixed", () => {
    const transform = { scale: 1, translateX: 100, translateY: 50 };
    const point = { x: 300, y: 200 };
    const next = zoomDiagramAtPoint(transform, point, 2);
    // 锚点的图表坐标 (200,150) 在新 scale 下仍应投影到 (300,200)。
    assert.equal((point.x - next.translateX) / next.scale, 200);
    assert.equal((point.y - next.translateY) / next.scale, 150);
  });

  it("panDiagram shifts translate only", () => {
    const next = panDiagram(
      { scale: 1.5, translateX: 10, translateY: -10 },
      { x: 5, y: 5 },
    );
    assert.deepEqual(next, { scale: 1.5, translateX: 15, translateY: -5 });
  });

  it("fitDiagramToViewport zooms small diagrams up to MAX_DIAGRAM_SCALE", () => {
    const next = fitDiagramToViewport({
      diagramWidth: 200,
      diagramHeight: 100,
      viewportWidth: 800,
      viewportHeight: 600,
      padding: 0,
    });
    // min(800/200, 600/100)=4 → 夹取上限就是 4：fit 会放大过小的图表。
    assert.equal(next.scale, 4);
    assert.equal(next.translateX, 0);
    assert.equal(next.translateY, 100);
  });

  it("fitDiagramToViewport shrinks oversized diagrams and centers", () => {
    const next = fitDiagramToViewport({
      diagramWidth: 1000,
      diagramHeight: 500,
      viewportWidth: 500,
      viewportHeight: 500,
      padding: 0,
    });
    // 宽度受限：scale=0.5，居中后 x 留白 0、y 留白 125。
    assert.equal(next.scale, 0.5);
    assert.equal(next.translateX, 0);
    assert.equal(next.translateY, 125);
  });

  it("fitDiagramToViewport accounts for diagram offset inside the SVG", () => {
    const next = fitDiagramToViewport({
      diagramWidth: 100,
      diagramHeight: 100,
      diagramX: 50,
      diagramY: 0,
      viewportWidth: 300,
      viewportHeight: 300,
      padding: 0,
    });
    // scale=min(3,3)→夹到 3；图形在 SVG 内偏移 50，居中要把它算进平移。
    assert.equal(next.scale, 3);
    assert.equal(next.translateX, -150);
    assert.equal(next.translateY, 0);
  });

  it("fitDiagramToViewport returns identity for empty metrics", () => {
    assert.deepEqual(
      fitDiagramToViewport({
        diagramWidth: 0,
        diagramHeight: 0,
        viewportWidth: 500,
        viewportHeight: 500,
      }),
      { scale: 1, translateX: 0, translateY: 0 },
    );
  });
});
