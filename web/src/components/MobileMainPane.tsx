import { lazy, Suspense } from "react";

import { TerminalSessionStack } from "./TerminalSessionStack";
import { ForecastBand } from "./ForecastBand";
import { QueuedMessagesBand } from "./QueuedMessagesBand";
import { BudgetFrame } from "./OwnerBudget";
import { PairedShellPane } from "./PairedTerminal";
import { BackgroundAgentsPanel } from "./acp/BackgroundAgentsPanel";
import { TimelinePane } from "./TimelinePane";
import { TaskInfoPane } from "./TaskInfoPane";
import { ForYouPane } from "./ForYouPane";

import { FilesPane } from "./FilesPane";
import { DiffFileList } from "./diff/DiffFileList";
import { DiffFileViewer } from "./diff/DiffFileViewer";
import { CommentsBanner } from "./diff/comments/CommentsBanner";
import { SendCommentsDialog } from "./diff/comments/SendCommentsDialog";
import { PluginPaneBody } from "./plugin/PluginPane";
import type { RightPanelView } from "../lib/rightPanelView";
import { isPluginPaneId, type PluginPane } from "../lib/pluginPanes";
import type { RepoBase, RichDiffFile, SessionResponse } from "../lib/types";
import type { useDiffComments } from "../hooks/useDiffComments";
import type { FileRef } from "../lib/fileRef";

const StructuredView = lazy(() => import("./acp/StructuredView").then((m) => ({ default: m.StructuredView })));

interface Props {
  profile?: string;
  view: RightPanelView;
  pluginPanes: PluginPane[];
  onBackToAgent: () => void;
  onOpenAgentsPane: () => void;
  pairedMounted: boolean;
  activeSession: SessionResponse | null;
  activeSessionId: string | null;
  sessions: SessionResponse[];
  webSettings: { persistentTerminals: boolean; maxPersistentTerminals: number };
  selectedFilePath: string | null;
  selectedRepoName: string | undefined;
  selectedFileLine: number | undefined;
  revision: number;
  diffFiles: RichDiffFile[];
  perRepoBases: RepoBase[];
  warning: string | null;
  diffFilesLoading: boolean;
  onSelectFile: (path: string, repoName?: string) => void;
  onOpenFileRef: (ref: FileRef) => void;
  onCloseFile: () => void;
  onDiffRefresh: () => void;
  commentsEnabled: boolean;
  commentSendEnabled: boolean;
  commentSendDisabledReason: string;
  diffComments: ReturnType<typeof useDiffComments>;
  commentsIsMultiRepo: boolean;
  sendDialogOpen: boolean;
  onOpenSendDialog: () => void;
  onCloseSendDialog: () => void;
  onClearSelectedFile: () => void;
  onPickPanel: (view: RightPanelView) => void;
  readOnly: boolean;
}

function layerClass(active: boolean): string {
  const base = "absolute inset-0 flex flex-col min-h-0 overflow-hidden";
  return active ? base : `${base} invisible pointer-events-none`;
}

/** Keep terminal geometry and scrollback across switches; only the visible
 *  surface owns keyboard input. */
export function MobileMainPane({
  profile,
  view,
  pluginPanes,
  onBackToAgent,
  onOpenAgentsPane,
  pairedMounted,
  activeSession,
  activeSessionId,
  sessions,
  webSettings,
  selectedFilePath,
  selectedRepoName,
  selectedFileLine,
  revision,
  diffFiles,
  perRepoBases,
  warning,
  diffFilesLoading,
  onSelectFile,
  onOpenFileRef,
  onCloseFile,
  onDiffRefresh,
  commentsEnabled,
  commentSendEnabled,
  commentSendDisabledReason,
  diffComments,
  commentsIsMultiRepo,
  sendDialogOpen,
  onOpenSendDialog,
  onCloseSendDialog,
  onClearSelectedFile,
  onPickPanel,
  readOnly,
}: Props) {
  const activePluginPane = isPluginPaneId(view) ? (pluginPanes.find((p) => p.id === view) ?? null) : null;
  const viewLabel =
    view === "diff"
      ? "Diff"
      : view === "files"
        ? "Files"
        : view === "paired"
          ? "Paired terminal"
          : view === "agents"
            ? "Sub agents"
            : (activePluginPane?.title ?? "Plugin");
  const tabs = [
    ["foryou", "For you"],
    ["taskinfo", "Task info"],
    ["timeline", "Timeline"],
  ] as const;
  return (
    <div className="flex-1 flex flex-col min-h-0">
      {view !== "agent" && (
        <div className="flex items-center gap-2 h-9 px-2 border-b border-surface-700/60 bg-surface-900 shrink-0">
          <button
            onClick={onBackToAgent}
            data-testid="mobile-back-to-agent"
            className="flex items-center gap-1 px-2 py-1 rounded-md text-xs text-text-secondary hover:text-text-primary hover:bg-surface-800 cursor-pointer transition-colors"
          >
            <span aria-hidden>&larr;</span> Agent
          </button>
          {tabs.some(([id]) => id === view) ? (
            tabs.map(([id, label]) => (
              <button
                type="button"
                key={id}
                aria-pressed={id === view}
                className="h-full border-b-2 border-transparent aria-pressed:border-brand-400 text-xs px-1 text-text-secondary aria-pressed:text-text-primary"
                onClick={() => onPickPanel(id)}
              >
                {label}
              </button>
            ))
          ) : (
            <span className="text-xs text-text-dim">{viewLabel}</span>
          )}
        </div>
      )}
      {view === "agent" && activeSessionId && (
        <ForecastBand key={activeSessionId} sessionId={activeSessionId} summary={activeSession?.forecast} />
      )}
      {view === "agent" && <QueuedMessagesBand count={activeSession?.queued_messages} />}
      <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
        <div className={layerClass(view === "agent")} inert={view !== "agent"}>
          <BudgetFrame session={activeSession} sessions={sessions}>
            {activeSession?.view === "structured" ? (
              <Suspense fallback={null}>
                <StructuredView
                  key={activeSessionId}
                  sessionId={activeSessionId!}
                  acpWorkerState={activeSession.acp_worker_state ?? "absent"}
                  rateLimitAutoResume={activeSession.rate_limit_auto_resume}
                  tool={activeSession.tool}
                  acpAgent={activeSession.acp_agent ?? null}
                  acpProvider={activeSession.acp_provider ?? null}
                  clearAliases={activeSession.clear_aliases}
                  archivedAt={activeSession.archived_at ?? null}
                  snoozedUntil={activeSession.snoozed_until ?? null}
                  trashedAt={activeSession.trashed_at ?? null}
                  onOpenFileRef={onOpenFileRef}
                  fileRefSession={activeSession}
                  onOpenAgentsPane={onOpenAgentsPane}
                  isSandboxed={activeSession.is_sandboxed}
                />
              </Suspense>
            ) : (
              // Clear the home indicator without changing the keyboard-open lift.
              <div className="home-indicator-clearance flex-1 flex flex-col min-h-0 overflow-hidden">
                <TerminalSessionStack
                  profile={profile}
                  readOnly={readOnly}
                  active={view === "agent"}
                  activeSessionId={activeSessionId!}
                  sessions={sessions.filter((session) => session.view !== "structured")}
                  persistent={webSettings.persistentTerminals}
                  maxPersistentTerminals={webSettings.maxPersistentTerminals}
                />
              </div>
            )}
          </BudgetFrame>
        </div>

        {pairedMounted && (
          // Match the agent terminal’s home-indicator clearance.
          <div
            className={`home-indicator-clearance ${layerClass(view === "paired")}`}
            inert={view !== "paired"}
            data-testid="mobile-paired-layer"
          >
            <PairedShellPane session={activeSession} sessionId={activeSessionId} active={view === "paired"} />
          </div>
        )}

        {view === "diff" && (
          // Reserve the bottom home-indicator inset here (the App root no longer
          // does; see index.css .safe-area-inset) so the last diff row clears it.
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            {selectedFilePath && activeSessionId ? (
              <DiffFileViewer
                sessionId={activeSessionId}
                filePath={selectedFilePath}
                repoName={selectedRepoName}
                targetLine={selectedFileLine}
                revision={revision}
                onClose={onCloseFile}
                commentsEnabled={commentsEnabled}
                commentsStore={diffComments}
              />
            ) : (
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                {commentsEnabled && diffComments.count > 0 && (
                  <CommentsBanner
                    count={diffComments.count}
                    sendEnabled={commentSendEnabled}
                    sendDisabledReason={commentSendDisabledReason}
                    onSend={onOpenSendDialog}
                    onDiscardAll={diffComments.clearComments}
                  />
                )}
                <DiffFileList
                  files={diffFiles}
                  perRepoBases={perRepoBases}
                  warning={warning}
                  selectedPath={selectedFilePath}
                  selectedRepoName={selectedRepoName}
                  loading={diffFilesLoading}
                  onSelectFile={onSelectFile}
                  sessionId={activeSessionId}
                  repoPath={activeSession?.main_repo_path ?? activeSession?.project_path ?? null}
                  baseBranchOverride={activeSession?.base_branch_override ?? null}
                  onBaseBranchChanged={onDiffRefresh}
                />
              </div>
            )}
          </div>
        )}

        {view === "agents" && (
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <BackgroundAgentsPanel sessionId={activeSessionId} />
          </div>
        )}

        {view === "files" && (
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <FilesPane key={activeSessionId ?? "none"} sessionId={activeSessionId} />
          </div>
        )}

        {view === "timeline" && (
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <TimelinePane sessions={sessions} openSessionId={activeSessionId} />
          </div>
        )}
        {view === "taskinfo" && (
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <TaskInfoPane
              key={activeSessionId ?? "none"}
              session={activeSession ?? null}
              sessions={sessions}
              readOnly={!!readOnly}
            />
          </div>
        )}
        {view === "foryou" && (
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <ForYouPane
              profile={profile}
              sessions={sessions}
              sessionId={activeSessionId}
              queued={activeSession?.queued_messages}
              readOnly={readOnly}
            />
          </div>
        )}
        {activePluginPane && (
          // Reserve the bottom home-indicator inset here too (see the diff and paired wrappers); the App root no
          // longer does.
          <div
            className="absolute inset-0 z-10 flex flex-col min-h-0 overflow-hidden bg-surface-900"
            data-testid="mobile-plugin-layer"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <PluginPaneBody entry={activePluginPane.entry} />
          </div>
        )}
      </div>
      {sendDialogOpen && commentsEnabled && activeSessionId && (
        <SendCommentsDialog
          sessionId={activeSessionId}
          delivery={activeSession?.view === "structured" ? "structured" : "terminal"}
          comments={diffComments.comments}
          isMultiRepo={commentsIsMultiRepo}
          sendEnabled={commentSendEnabled}
          sendDisabledReason={commentSendDisabledReason}
          introDraft={diffComments.introDraft}
          outroDraft={diffComments.outroDraft}
          clearAfterSend={diffComments.clearAfterSend}
          onChangeIntro={diffComments.setIntroDraft}
          onChangeOutro={diffComments.setOutroDraft}
          onChangeClearAfterSend={diffComments.setClearAfterSend}
          onClose={onCloseSendDialog}
          onSent={() => {
            if (diffComments.clearAfterSend) {
              diffComments.clearComments();
              diffComments.setIntroDraft("");
              diffComments.setOutroDraft("");
            }
            onCloseSendDialog();
            onClearSelectedFile();
            if (activeSession?.view !== "structured") onBackToAgent();
          }}
        />
      )}
    </div>
  );
}
