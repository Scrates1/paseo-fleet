import test from "node:test";
import assert from "node:assert/strict";
import "./setup.ts";
import type { ScrollView, View } from "react-native";
import type { SkillWorkflow } from "../shared/contracts.ts";
import {
  applyNodeDrafts, createNodeDraft, nodeKey, patchNode, validInstanceCount,
} from "../client/workflow-node-draft.ts";
import { WorkflowViewport, roleProgress } from "../client/workflow-viewport.ts";

test("Instance counts accept optional positive counts, bounded ranges or N, and enforce the raw length", () => {
  for (const value of ["", " ", "1", "999", "1..2", "1..N", " 2..999 ", "1".padStart(24)]) {
    assert.equal(validInstanceCount(value), true, value);
  }
  for (const value of ["0", "01", "1000", "-1", "N", "1..0", "5..2", "1...", "2.0", "1..n", "1..1000", "1".padStart(25)]) {
    assert.equal(validInstanceCount(value), false, value);
  }
});

test("Workflow patches isolate skill and mode, revert cleanly and retain translations and shared write access", () => {
  const workflow: SkillWorkflow = {
    version: 1,
    roles: [{ id: "worker", writable: false, name: "Worker", summary: { en: "Work", "zh-CN": "执行" } }],
    modes: ["one", "two"].map((id) => ({
      id, name: id, stages: [{
        id: "stage", role: "worker", name: { en: "Build", "zh-CN": "构建" },
        summary: { en: "Compile", "zh-CN": "编译" }, count: "1",
      }],
    })),
  };
  const original = structuredClone(workflow);
  const location = { skillName: "a", modeId: "one", stageId: "stage" };
  const first = createNodeDraft(location, workflow, "zh-CN");
  const second = createNodeDraft({ ...location, modeId: "two" }, workflow, "zh-CN");
  const other = createNodeDraft({ ...location, skillName: "b" }, workflow, "zh-CN");
  let drafts = patchNode({}, first, { name: "打包", summary: "", count: "1..N", writable: true });
  drafts = patchNode(drafts, second, { humanStop: true });
  drafts = patchNode(drafts, other, { name: "独立" });
  assert.equal(Object.keys(drafts).length, 3);
  const updated = applyNodeDrafts(workflow, Object.values(drafts).filter((d) => d.skillName === "a"));
  assert.equal(updated.roles[0].writable, true);
  assert.deepEqual(updated.modes[0].stages[0], {
    id: "stage", role: "worker", name: { en: "Build", "zh-CN": "打包" },
    summary: { en: "Compile", "zh-CN": "执行" }, count: "1..N",
  });
  assert.equal(updated.modes[1].stages[0].humanStop, true);
  assert.deepEqual(updated.modes[1].stages[0].name, original.modes[1].stages[0].name);
  assert.deepEqual(workflow, original);
  drafts = patchNode(drafts, second, { writable: false, humanStop: false });
  assert.equal(drafts[nodeKey(first)].writable, false);
  drafts = patchNode(drafts, first, first.original);
  assert.deepEqual(Object.keys(drafts), [nodeKey(other)]);
  assert.deepEqual(patchNode(drafts, other, other.original), {});
});

test("Progress is visible only for mounted panels within the scroll viewport, and review scrolls to the failed bar", () => {
  const viewport = new WorkflowViewport();
  const offsets: number[] = [];
  const visible: boolean[] = [];
  let top = 620;
  const scroll = {
    getNativeScrollRef: () => ({ getBoundingClientRect: () => ({ top: 100, height: 500 }) }),
    scrollTo: ({ y }: { y: number }) => offsets.push(y),
  } as unknown as ScrollView;
  const bar = {
    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) =>
      callback(0, top, 320, 32),
  } as unknown as View;
  const events = viewport.bind("skills");
  events.ref(scroll);
  events.onLayout();
  viewport.bar("test", bar, (value) => visible.push(value));
  assert.equal(viewport.isVisible("test"), false);
  top = 580;
  events.onScroll({ nativeEvent: { contentOffset: { y: 40 } } });
  assert.equal(viewport.isVisible("test"), true);
  top = 67;
  events.onScroll({ nativeEvent: { contentOffset: { y: 553 } } });
  assert.deepEqual(visible, [false, true, false]);
  viewport.goTo("test", true);
  assert.equal(offsets.at(-1), 510);
  viewport.bar("test", null);
  events.ref(null);
  viewport.goTo("test");
  events.ref(scroll);
  top = 200;
  viewport.card("test", bar);
  events.onLayout();
  assert.deepEqual(offsets.slice(-2), [553, 643]);
  viewport.bar(roleProgress, bar);
  assert.equal(viewport.isVisible("test"), false);
  assert.equal(viewport.isVisible(roleProgress), true);
  viewport.bar(roleProgress, null);
  assert.equal(viewport.isVisible(roleProgress), false);
});
