import type { NativeMethods, ScrollView, View } from "react-native";

export const orderProgress = Symbol("role order");
export const roleProgress = Symbol("role update");
export const skillProgress = Symbol("skill update");
type Source = string | symbol;
type Bounds = { top: number; height: number };
type ProgressView = { view: View; onVisible?: (visible: boolean) => void };

function measure(view: NativeMethods | ScrollView, result: (bounds: Bounds) => void) {
  if ("getBoundingClientRect" in view && typeof view.getBoundingClientRect === "function") {
    result(view.getBoundingClientRect());
  } else if ("measureInWindow" in view) {
    view.measureInWindow((_, top, _width, height) => result({ top, height }));
  }
}

// Mounted progress panels share the dashboard scroll viewport. Only a failed panel
// crossing the viewport edge needs to change the persistent notification.
export class WorkflowViewport {
  private scroll: ScrollView | null = null;
  private offsets = new Map<string, number>();
  private bars = new Map<Source, ProgressView>();
  private cards = new Map<string, View>();
  private bounds?: Bounds;
  private visible = new Set<Source>();
  private tab = "";
  private pending?: { name: string; progress: boolean };

  bind(tab: string) {
    return {
      ref: (view: ScrollView | null) => {
        this.scroll = view;
        if (tab !== this.tab) this.bounds = undefined;
        this.tab = tab;
      },
      scrollEventThrottle: 100,
      onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => {
        this.offsets.set(tab, event.nativeEvent.contentOffset.y);
        for (const [name, panel] of this.bars) this.measurePanel(name, panel);
      },
      onLayout: () => {
        const scroll = this.scroll;
        if (!scroll) return;
        scroll.scrollTo({ y: this.offsets.get(tab) ?? 0, animated: false });
        measure(scroll.getNativeScrollRef?.() ?? scroll, (bounds) => {
          if (this.scroll !== scroll) return;
          this.bounds = bounds;
          for (const [name, panel] of this.bars) this.measurePanel(name, panel);
          this.reveal();
        });
      },
    };
  }

  private measurePanel(name: Source, panel: ProgressView) {
    measure(panel.view, ({ top, height }) => {
      const bounds = this.bounds;
      if (!bounds || this.bars.get(name) !== panel) return;
      const visible = height > 0 && top < bounds.top + bounds.height && top + height > bounds.top;
      if (visible) this.visible.add(name);
      else this.visible.delete(name);
      panel.onVisible?.(visible);
    });
  }

  isVisible(name: Source) {
    return !!this.scroll && this.visible.has(name);
  }

  bar(name: Source, view: View | null, onVisible?: ProgressView["onVisible"]) {
    if (view) {
      const panel = { view, onVisible };
      this.bars.set(name, panel);
      this.measurePanel(name, panel);
    } else {
      this.visible.delete(name);
      this.bars.delete(name);
    }
  }

  card(name: string, view: View | null) {
    if (view) this.cards.set(name, view);
    else this.cards.delete(name);
  }

  goTo(name: string, progress = false) {
    this.pending = { name, progress };
    this.reveal();
  }

  reveal() {
    const request = this.pending;
    const bounds = this.bounds;
    if (!request || !this.scroll || !bounds || this.tab !== "skills") return;
    const target = request.progress ? this.bars.get(request.name)?.view : this.cards.get(request.name);
    if (!target) return;
    measure(target, ({ top }) => {
      if (this.pending !== request || !this.scroll) return;
      this.pending = undefined;
      this.scroll.scrollTo({ y: Math.max(0, (this.offsets.get("skills") ?? 0) + top - bounds.top - 10), animated: true });
    });
  }
}
