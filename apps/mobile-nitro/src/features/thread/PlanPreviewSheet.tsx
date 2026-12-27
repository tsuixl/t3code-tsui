import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T3UIKit } from "app-t3uikit";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { renderRoot, View, ViewController } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Markdown } from "../markdown/Markdown.tsx";

const previewAtom = Atom.make<{ readonly markdown: string; readonly close: () => void } | null>(
  null,
).pipe(Atom.keepAlive);
let sheet: ViewController | undefined;
let native: T3UIKit | undefined;

export function openPlanPreviewSheet(title: string, markdown: string, signal: AbortSignal) {
  if (signal.aborted || appAtomRegistry.get(previewAtom) !== null) return;
  const uikit = (native ??= new T3UIKit());
  const clear = () => {
    signal.removeEventListener("abort", close);
    if (appAtomRegistry.get(previewAtom) !== preview) return false;
    appAtomRegistry.set(previewAtom, null);
    return true;
  };
  const close = () => {
    if (clear()) uikit.dismissSheet();
  };
  const preview = { markdown, close };
  appAtomRegistry.set(previewAtom, preview);
  signal.addEventListener("abort", close, { once: true });
  if (sheet === undefined) {
    sheet = new ViewController();
    renderRoot(
      <RegistryContext.Provider value={appAtomRegistry}>
        <PlanPreviewSheet />
      </RegistryContext.Provider>,
      sheet,
    );
  }
  uikit.presentSheet(sheet, title, "", () => {}, clear);
}

function PlanPreviewSheet() {
  const preview = useAtomValue(previewAtom);
  const theme = useTheme();
  const m = useMessages();
  if (preview === null) return null;
  return (
    <View layout={{ flex: 1 }} style={{ background: theme.sheet }}>
      {Platform.OS === "android" ? (
        <View layout={{ alignItems: "flex-end", paddingRight: 20 }}>
          <Button label={m(msg("Close"))} compact tone="text" onPress={preview.close} />
        </View>
      ) : null}
      <ScrollPage lazy paddingHorizontal={20} paddingTop={16} paddingBottom={24}>
        <Markdown text={preview.markdown} />
      </ScrollPage>
    </View>
  );
}
