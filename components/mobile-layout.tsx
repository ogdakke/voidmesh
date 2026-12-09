import { useState } from "react";
import {
  ColorFilter,
  Component,
  ControlSlider,
  Copy,
  Download,
  Palette,
  Settings,
} from "iconoir-react";
import { Canvas } from "./canvas";
import { MediaControls } from "./media-controls/media-controls.tsx";
import { MobileControls } from "./mobile-controls.tsx";
import { MobileBottomBar } from "./mobile-bottom/mobile-bottom-bar.tsx";
import { useMobileBarItems } from "./mobile-bottom/use-mobile-bar-items.ts";
import { debugBarItem } from "./mobile-bottom/bar-items.ts";
import { DeleteDropZone } from "./delete-drop-zone/delete-drop-zone.tsx";
import { ActionLayer } from "./action-layer/action-layer.tsx";
import { CopyPasteDrawer } from "./action-layer/copy-paste-drawer.tsx";
import { IonDuplicateOutline } from "./icons/duplicate.tsx";
import { MaterialSymbolsResetImage } from "./icons/reset-image.tsx";
import { MobileExportDrawer } from "./export-knobs/export-knobs.mobile.tsx";
import { useCanvasCommands, useDebugMode, useMultiSelectMode } from "#context/use-canvas.ts";
import { useActionLayer } from "#hooks/use-action-layer.ts";
import { useLayout } from "#context/use-layout.ts";
import { useEntityDrag } from "#hooks/use-entity-drag.ts";
import { useIsCompactLandscape } from "#hooks/use-is-mobile.ts";
import { OrientationContext } from "#ui/orientation/index.ts";

function MobileActionLayer() {
  const { duplicateEntities, resetSelectionToDefaults } = useCanvasCommands();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [exportDrawerOpen, setExportDrawerOpen] = useState(false);

  return (
    <>
      <ActionLayer.Root>
        <ActionLayer.Item order={0} onAction={() => setDrawerOpen(true)} label="Copy/Paste Effects">
          <Copy />
        </ActionLayer.Item>
        <ActionLayer.Item order={1} onAction={duplicateEntities} label="Duplicate">
          <IonDuplicateOutline />
        </ActionLayer.Item>
        <ActionLayer.Item order={2} onAction={resetSelectionToDefaults} label="Reset">
          <MaterialSymbolsResetImage />
        </ActionLayer.Item>
        <ActionLayer.Item order={3} onAction={() => setExportDrawerOpen(true)} label="Export">
          <Download />
        </ActionLayer.Item>
      </ActionLayer.Root>
      <CopyPasteDrawer open={drawerOpen} onOpenChange={setDrawerOpen} />
      <MobileExportDrawer
        open={exportDrawerOpen}
        onOpenChange={setExportDrawerOpen}
        trigger={false}
      />
    </>
  );
}

function MobileFloat({ isLandscape }: { isLandscape: boolean }) {
  const multiSelectMode = useMultiSelectMode();
  const { entityDragActive } = useEntityDrag();
  const { isFullscreen } = useLayout();
  const { active: actionLayerActive } = useActionLayer();
  const debugMode = useDebugMode();
  const { activeItem, disabledByItem, setActiveItem } = useMobileBarItems();
  const hideMobileControls = isFullscreen || actionLayerActive || entityDragActive;
  const hideMediaControls = hideMobileControls || multiSelectMode;

  return (
    <div className="mobile-float" data-fullscreen={isFullscreen || undefined}>
      <MobileActionLayer />
      <DeleteDropZone />
      <MediaControls hidden={hideMediaControls} />
      <div className="mobile-controls-container" hidden={hideMobileControls}>
        <OrientationContext value={isLandscape ? "vertical" : "horizontal"}>
          <MobileControls activeItem={activeItem} />
        </OrientationContext>
      </div>

      <MobileBottomBar
        tabs={[
          {
            value: "style",
            label: "Style",
            icon: <Component />,
            disabled: disabledByItem["style"],
          },
          {
            value: "parameters",
            label: "Params",
            icon: <ControlSlider style={{ marginInline: "1px -1px" }} />,
            disabled: disabledByItem["parameters"],
          },
          {
            value: "colors",
            label: "Colors",
            icon: <Palette />,
            disabled: disabledByItem["colors"],
          },
          {
            value: "adjustments and post-processing",
            label: "Adjust",
            icon: <ColorFilter />,
            disabled: disabledByItem["adjustments and post-processing"],
          },
          ...(debugMode
            ? [
                {
                  value: debugBarItem,
                  label: "Debug",
                  icon: <Settings />,
                  disabled: disabledByItem[debugBarItem],
                },
              ]
            : []),
        ]}
        value={activeItem}
        onChange={setActiveItem}
      />
    </div>
  );
}

export default function MobileLayout() {
  const isLandscape = useIsCompactLandscape();
  return (
    <div className="mobile-layout" data-orientation={isLandscape ? "landscape" : "portrait"}>
      <div className="content mobile-content">
        <Canvas />
      </div>
      <MobileFloat isLandscape={isLandscape} />
    </div>
  );
}
