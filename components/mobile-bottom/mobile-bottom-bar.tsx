import "./mobile-bottom-bar.css";
import { Button, TabBar } from "glisse";
import { Enlarge, Reduce } from "iconoir-react";
import { useLayout } from "#context/use-layout.ts";
import { useCanvasPreferences } from "#context/use-canvas.ts";
import { useIsCompactLandscape } from "#hooks/use-is-mobile.ts";
import { haptic } from "#lib/haptic.ts";
import { MobileBottomRail } from "./mobile-bottom-rail.tsx";
import type { MobileBottomBarProps } from "./mobile-bottom-bar.types.ts";

export type { MobileBottomBarProps, MobileBottomBarTab } from "./mobile-bottom-bar.types.ts";

/**
 * Floating mobile tab bar. Portrait uses Glisse's liquid-glass TabBar with the fullscreen
 * toggle on its own round glass button beside it; phone landscape uses the vertical rail.
 */
export function MobileBottomBar<T extends string>(props: MobileBottomBarProps<T>) {
  const isLandscape = useIsCompactLandscape();
  return isLandscape ? <MobileBottomRail {...props} /> : <GlassTabBar {...props} />;
}

function GlassTabBar<T extends string>({ tabs, value, onChange }: MobileBottomBarProps<T>) {
  const { isFullscreen, toggleFullscreen } = useLayout();
  const { haptics } = useCanvasPreferences();
  const disabledValue = (candidate: string) =>
    tabs.find((tab) => tab.value === candidate)?.disabled ?? true;
  const shownValue = value !== null && !disabledValue(value) && !isFullscreen ? value : null;

  return (
    <div
      className="mobile-bottom-bar-container mobile-glass-bar"
      data-fullscreen={isFullscreen || undefined}
    >
      <TabBar
        className="mobile-tab-bar"
        aria-label="Effect panels"
        inert={isFullscreen}
        items={tabs.map((tab) => ({
          value: tab.value,
          // TabBar has no per-item disabled state. The marker lets CSS dim every copy of the
          // tab (label, lensed and tinted rows), and onValueChange rejects the pick, which
          // springs the lens back to the controlled value.
          icon: <span data-tab-disabled={tab.disabled || undefined}>{tab.icon}</span>,
          label: tab.label,
        }))}
        value={shownValue}
        onValueChange={(next) => {
          if (disabledValue(next) || next === value) return;
          haptic({ wantsHaptic: haptics });
          onChange(next as T);
        }}
      />
      <Button
        className="glass-fullscreen-btn icon-crossfade"
        data-active={isFullscreen || undefined}
        aria-label={`Toggle fullscreen ${isFullscreen ? "off" : "on"}`}
        icon={
          <>
            <Reduce className={isFullscreen ? "icon-visible" : "icon-hidden"} />
            <Enlarge className={isFullscreen ? "icon-hidden" : "icon-visible"} />
          </>
        }
        onClick={() => {
          haptic({ wantsHaptic: haptics });
          toggleFullscreen();
        }}
      />
    </div>
  );
}
