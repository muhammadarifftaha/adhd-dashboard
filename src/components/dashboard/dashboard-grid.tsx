"use client";

import "react-grid-layout/css/styles.css";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_BREAKPOINTS,
  DEFAULT_COLS,
  ResponsiveGridLayout,
  useContainerWidth,
  type Layout,
  type ResizeHandleAxis,
  type ResponsiveLayouts,
} from "react-grid-layout";
import { Lock, LockOpen, RotateCcw } from "lucide-react";

import { cn } from "@lib/utils";
import { Button } from "@components/ui/button";
import WidgetCard from "@components/dashboard/widget-card";
import { WIDGETS } from "@components/dashboard/widgets";
import { saveDashboardLayout } from "@components/dashboard/actions";
import {
  DEFAULT_LAYOUTS,
  WIDGET_IDS,
  type DashboardLayouts,
} from "@lib/schema/dashboard";

const ROW_HEIGHT = 80;
const MARGIN: readonly [number, number] = [16, 16];
const SAVE_DEBOUNCE_MS = 800;

// Custom resize grip: a quarter-circle arc hugging the card's rounded bottom-right
// corner. The handle box is 20x20 at the item's bottom-right; the card uses
// `rounded-xl` (= --radius * 1.4 = 14px), so the corner's arc is centred 14px in
// from each edge, i.e. (6,6) in this box. The arc is concentric with it, inset 4px
// (radius 10), so it follows the card's curve. Keep CORNER_RADIUS in step with
// the card's radius in widget-card.tsx.
const HANDLE_SIZE = 20;
const CORNER_RADIUS = 14;
const GRIP_INSET = 4;
const GRIP_CENTER = HANDLE_SIZE - CORNER_RADIUS;
const GRIP_RADIUS = CORNER_RADIUS - GRIP_INSET;
const GRIP_PATH = `M${GRIP_CENTER + GRIP_RADIUS} ${GRIP_CENTER} A${GRIP_RADIUS} ${GRIP_RADIUS} 0 0 1 ${GRIP_CENTER} ${GRIP_CENTER + GRIP_RADIUS}`;

// react-resizable requires the ref to land on the handle element, and adds the
// drag listeners to it itself.
function renderResizeHandle(axis: ResizeHandleAxis, ref: React.Ref<HTMLElement>) {
  return (
    <span
      ref={ref as React.Ref<HTMLSpanElement>}
      className={`react-resizable-handle react-resizable-handle-${axis}`}
    >
      <svg
        viewBox={`0 0 ${HANDLE_SIZE} ${HANDLE_SIZE}`}
        className="size-full"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.5}
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d={GRIP_PATH} />
      </svg>
    </span>
  );
}

export default function DashboardGrid({
  initialLayouts,
}: {
  initialLayouts: DashboardLayouts;
}) {
  // Replaces v1's WidthProvider HOC: observes the container with a ResizeObserver
  // and gates the grid until the first measurement so SSR has no width to mismatch.
  const { width, containerRef, mounted } = useContainerWidth();
  const [layouts, setLayouts] = useState<ResponsiveLayouts>(initialLayouts);

  // Layout lock: a per-device UI guard against accidental drags/resizes. Stored
  // in localStorage (not the DB) — it's a local preference, not shared state.
  // Read after mount so the server render (no window) stays consistent.
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    setLocked(localStorage.getItem("dashboard-locked") === "true");
  }, []);
  const toggleLock = useCallback(() => {
    setLocked((prev) => {
      const next = !prev;
      localStorage.setItem("dashboard-locked", String(next));
      return next;
    });
  }, []);

  // RGL fires onLayoutChange on mount (and on window resizes) with layouts it
  // derived, not user edits. Only persist once the user has actually dragged or
  // resized, and debounce so a drag gesture is one write, not dozens.
  const interacted = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback((next: ResponsiveLayouts) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void saveDashboardLayout(next);
    }, SAVE_DEBOUNCE_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, []);

  const handleLayoutChange = useCallback(
    (_current: Layout, allLayouts: ResponsiveLayouts) => {
      setLayouts(allLayouts);
      if (interacted.current) persist(allLayouts);
    },
    [persist],
  );

  const markInteracted = useCallback(() => {
    interacted.current = true;
  }, []);

  const resetLayout = useCallback(() => {
    interacted.current = true;
    setLayouts(DEFAULT_LAYOUTS);
    persist(DEFAULT_LAYOUTS);
  }, [persist]);

  return (
    <div
      ref={containerRef}
      className={cn("w-full", locked && "dashboard-locked")}
    >
      {mounted ? (
        <>
          <div className="mb-2 flex justify-end gap-1">
            <Button
              variant={locked ? "secondary" : "ghost"}
              size="sm"
              onClick={toggleLock}
              aria-pressed={locked}
            >
              {locked ? <Lock /> : <LockOpen />}
              {locked ? "Locked" : "Lock"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={resetLayout}
              disabled={locked}
            >
              <RotateCcw />
              Reset layout
            </Button>
          </div>
          <ResponsiveGridLayout<string>
            width={width}
            layouts={layouts}
            breakpoints={DEFAULT_BREAKPOINTS}
            cols={DEFAULT_COLS}
            rowHeight={ROW_HEIGHT}
            margin={MARGIN}
            containerPadding={[0, 0]}
            // `bounded` keeps a dragged card inside the grid so it can't be pulled
            // off-screen and make the page grow scrollbars.
            dragConfig={{ enabled: !locked, bounded: true, handle: ".drag-handle", cancel: ".no-drag" }}
            resizeConfig={{
              enabled: !locked,
              handles: ["se"],
              handleComponent: renderResizeHandle,
            }}
            onLayoutChange={handleLayoutChange}
            onDragStop={markInteracted}
            onResizeStop={markInteracted}
          >
            {WIDGET_IDS.map((id) => (
              <div key={id}>
                <WidgetCard title={WIDGETS[id].title} icon={WIDGETS[id].icon} settings={WIDGETS[id].settings}>
                  {WIDGETS[id].content}
                </WidgetCard>
              </div>
            ))}
          </ResponsiveGridLayout>
        </>
      ) : (
        // Reserve space while measuring to avoid a layout shift on first paint.
        <div className="min-h-[60vh]" />
      )}
    </div>
  );
}
