import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { DownloadIcon } from "lucide-react";
import { lazy, Suspense } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { textDirection } from "~/textDirection";
import { trackRequiredChunkLoad } from "../../lib/chunkReloadGuard";
import {
  buildProposedPlanMarkdownFilename,
  downloadPlanAsTextFile,
  normalizePlanMarkdownForExport,
} from "../../proposedPlan";
import ChatMarkdown from "../ChatMarkdown";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { FileSurfaceLoading } from "../files/fileSurfaceChrome";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { closeThreadOverlay, makeThreadOverlayAtom, useThreadOverlay } from "./ChatOverlayHosts";
import { MessageCopyButton } from "./MessageCopyButton";

interface PlanPreview {
  readonly title: string | null;
  readonly markdown: string;
}

type DocumentPreview =
  | { readonly kind: "plan"; readonly plan: PlanPreview }
  | { readonly kind: "attachment"; readonly attachment: ChatFileAttachment };

const documentPreviewDialogAtom = makeThreadOverlayAtom<DocumentPreview>("document-preview-dialog");

const LazyAttachmentFilePreview = lazy(() =>
  trackRequiredChunkLoad(() => import("../files/AttachmentFilePreview")).then((module) => ({
    default: module.AttachmentFilePreview,
  })),
);

export function openPlanPreviewDialog(threadRef: ScopedThreadRef, plan: PlanPreview): void {
  openDocumentPreviewDialog(threadRef, { kind: "plan", plan });
}

export function openAttachmentDocumentPreviewDialog(
  threadRef: ScopedThreadRef,
  attachment: ChatFileAttachment,
): void {
  openDocumentPreviewDialog(threadRef, { kind: "attachment", attachment });
}

function openDocumentPreviewDialog(threadRef: ScopedThreadRef, preview: DocumentPreview): void {
  useRightPanelStore.getState().markUserAction(rightPanelHostRef(threadRef));
  appAtomRegistry.set(documentPreviewDialogAtom, {
    threadKey: scopedThreadKey(threadRef),
    value: preview,
  });
}

export function PlanPreviewDialogHost({
  threadRef,
  cwd,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly cwd: string | undefined;
}) {
  const preview = useThreadOverlay(
    documentPreviewDialogAtom,
    threadRef ? scopedThreadKey(threadRef) : null,
  );
  if (preview === null || threadRef === null) return null;

  const close = (): boolean => {
    if (appAtomRegistry.get(documentPreviewDialogAtom)?.value !== preview) return false;
    useRightPanelStore.getState().markUserAction(rightPanelHostRef(threadRef));
    closeThreadOverlay(documentPreviewDialogAtom);
    return true;
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        className="h-[min(85dvh,56rem)] max-w-5xl overflow-hidden"
        closeButtonSize="icon-xs"
        bottomStickOnMobile={false}
        showCloseButton={preview.kind === "plan"}
      >
        {preview.kind === "attachment" ? (
          <>
            <DialogTitle className="sr-only" dir={textDirection(preview.attachment.name)}>
              {preview.attachment.name}
            </DialogTitle>
            <Suspense fallback={<FileSurfaceLoading />}>
              <LazyAttachmentFilePreview
                key={preview.attachment.id}
                name={preview.attachment.name}
                mimeType={preview.attachment.mimeType}
                sizeBytes={preview.attachment.sizeBytes}
                asset={{
                  environmentId: threadRef.environmentId,
                  attachmentId: preview.attachment.id,
                }}
                threadRef={threadRef}
                onClose={close}
              />
            </Suspense>
          </>
        ) : (
          <PlanPreviewContent plan={preview.plan} threadRef={threadRef} cwd={cwd} onClose={close} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function PlanPreviewContent({
  plan,
  threadRef,
  cwd,
  onClose,
}: {
  readonly plan: PlanPreview;
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string | undefined;
  readonly onClose: () => boolean;
}) {
  const gt = useGT();
  const title = plan.title ?? gt`Proposed plan`;
  const exportMarkdown = normalizePlanMarkdownForExport(plan.markdown);

  return (
    <>
      <div className="flex shrink-0 items-center justify-end gap-2 py-2 ps-6 pe-10">
        <MessageCopyButton text={exportMarkdown} label={gt`Copy to clipboard`} variant="ghost" />
        <Button
          variant="ghost"
          size="xs"
          onClick={() =>
            downloadPlanAsTextFile(buildProposedPlanMarkdownFilename(plan.markdown), exportMarkdown)
          }
        >
          <DownloadIcon />
          <T>Download as markdown</T>
        </Button>
      </div>
      <DialogPanel>
        {/* The authored heading stays in the full Markdown, including any links and formatting. */}
        <DialogTitle className={plan.title ? "sr-only" : "mb-4"} dir={textDirection(title)}>
          {title}
        </DialogTitle>
        <FileLinkOpenerContext
          value={(ref, path, line) => {
            if (onClose()) openFileLinkFromChat(ref, path, line);
          }}
        >
          <ChatMarkdown
            text={plan.markdown}
            cwd={cwd}
            environmentId={threadRef.environmentId}
            threadRef={threadRef}
          />
        </FileLinkOpenerContext>
      </DialogPanel>
    </>
  );
}
