import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  setThreadDocumentState,
  threadDocumentPlanId,
} from "@t3tools/client-runtime/state/thread-documents";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { proposedPlanTitle, stripDisplayedPlanMarkdown } from "@t3tools/shared/proposedPlanText";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages, useGT } from "gt-react-native";

import { useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { mobilePreferencesAtom } from "../../state/preferences";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { CopyTextButton } from "./CopyTextButton";
import { useUpdateThreadDocumentPreferences } from "./useThreadDocumentsMenu";

export function ProposedPlanCard(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | null | undefined;
  readonly documentThreadKey: string;
  readonly planId: string;
  readonly markdown: string;
  readonly renderMarkdown: (text: string) => ReactNode;
}) {
  const m = useMessages();
  const gt = useGT();
  const documentId = threadDocumentPlanId(props.planId);
  const removedFromDocuments = useAtomValue(
    mobilePreferencesAtom,
    (result) =>
      props.documentThreadKey !== "" &&
      AsyncResult.isSuccess(result) &&
      !result.waiting &&
      result.value.threadDocumentPreferences?.[props.documentThreadKey]?.removed.includes(
        documentId,
      ) === true,
  );
  const updateDocuments = useUpdateThreadDocumentPreferences(props.documentThreadKey);
  const canWrite = useAtomValue(projectEnvironment.writeFile.permissionAtom(props.environmentId));
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [lastPath, setLastPath] = useState("plan.md");
  const contents = `${props.markdown.trimEnd()}\n`;

  const save = async (path: string) => {
    const relativePath = path.trim();
    if (!canWrite || !props.workspaceRoot || inFlight.current) return;
    if (!relativePath) {
      Dialog.alert(gt`Enter a workspace path`);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setLastPath(relativePath);
    const result = await writeFile({
      environmentId: props.environmentId,
      input: { cwd: props.workspaceRoot, relativePath, contents },
    }).finally(() => {
      inFlight.current = false;
      setSaving(false);
    });
    if (result._tag === "Success") {
      Dialog.alert(gt`Plan saved to workspace`, result.value.relativePath);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(gt`Could not save plan`, errorDisplayMessage(error, m) ?? String(error));
    }
  };

  return (
    <View className="mb-3 gap-3 rounded-[20px] border border-border bg-card-alt p-4">
      <View className="flex-row items-center gap-2">
        <Text accessibilityRole="header" className="flex-1 font-t3-bold text-base text-foreground">
          {proposedPlanTitle(props.markdown) ?? gt`Proposed plan`}
        </Text>
        <CopyTextButton accessibilityLabel={gt`Copy plan`} text={contents} />
        {removedFromDocuments ? (
          <Menu
            accessibilityLabel={m(msg("Plan actions"))}
            actions={[{ id: "add-to-documents", title: m(msg("Add to documents")) }]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "add-to-documents") {
                updateDocuments((current) =>
                  setThreadDocumentState(
                    current,
                    documentId,
                    "normal",
                    props.workspaceRoot ?? null,
                  ),
                );
              }
            }}
          >
            <View className="size-[30px] items-center justify-center">
              <SymbolView
                name="ellipsis"
                size={13}
                tintColorClassName="icon-subtle"
                type="monochrome"
              />
            </View>
          </Menu>
        ) : null}
      </View>
      {props.renderMarkdown(stripDisplayedPlanMarkdown(props.markdown))}
      <View className="flex-row">
        <Button
          label={saving ? gt`Saving...` : gt`Save to workspace`}
          tone="secondary"
          disabled={!canWrite || !props.workspaceRoot || saving}
          onPress={() =>
            Dialog.prompt({
              title: gt`Save plan to workspace`,
              // The write replaces an existing file, and the RPC has no create-only mode.
              message: gt`Enter a path relative to the thread's workspace. A file already at that path is replaced.`,
              initialValue: lastPath,
              confirmText: gt({ context: "verb, confirm button" })`Save`,
              onConfirm: (path) => void save(path),
            })
          }
        />
      </View>
    </View>
  );
}
