'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  ExternalLink,
  FolderKanban,
  GripVertical,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { Project, Run, Status, Task } from './types';

type Stage = Task['stage'];

type BoardProps = {
  tasks: Task[];
  projects: Project[];
  runs: Run[];
  save: (t: Task) => Promise<void>;
  remove: (id: string) => Promise<void>;
  launch: (t: Task) => void;
  inspect: (id: string) => void;
  project: string;
};

type EditorState =
  | { mode: 'create'; stage: Stage }
  | { mode: 'edit'; task: Task };

const STAGES: ReadonlyArray<{ id: Stage; label: string }> = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'ready', label: 'Ready' },
  { id: 'doing', label: 'Doing' },
  { id: 'done', label: 'Done' },
];

const STATUS_LABEL: Record<Status, string> = {
  queued: 'Queued',
  running: 'Running',
  success: 'Success',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

const TITLE_MAX = 100;
const DESC_MAX = 4000;

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export default function Board({
  tasks,
  projects,
  runs,
  save,
  remove,
  launch,
  inspect,
  project,
}: BoardProps) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [formProject, setFormProject] = useState('');
  const [formStage, setFormStage] = useState<Stage>('backlog');
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formError, setFormError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<Stage | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [boardError, setBoardError] = useState('');

  const projectMap = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects]
  );

  const runMap = useMemo(
    () => new Map(runs.map((r) => [r.id, r])),
    [runs]
  );

  const visibleTasks = useMemo(
    () => (project === '' ? tasks : tasks.filter((t) => t.project === project)),
    [tasks, project]
  );

  const grouped = useMemo(() => {
    const map: Record<Stage, Task[]> = {
      backlog: [],
      ready: [],
      doing: [],
      done: [],
    };
    for (const task of visibleTasks) {
      map[task.stage].push(task);
    }
    return map;
  }, [visibleTasks]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (editor) {
      if (!dialog.open) {
        dialog.showModal();
      }
      titleInputRef.current?.focus();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [editor]);

  function openCreate(stage: Stage) {
    const fallbackProject =
      project !== '' && projectMap.has(project)
        ? project
        : (projects[0]?.id ?? '');
    setBoardError('');
    setFormProject(fallbackProject);
    setFormStage(stage);
    setFormTitle('');
    setFormDesc('');
    setFormError('');
    setConfirmDelete(false);
    setBusy(false);
    setEditor({ mode: 'create', stage });
  }

  function openEdit(task: Task) {
    setBoardError('');
    setFormProject(task.project);
    setFormStage(task.stage);
    setFormTitle(task.title);
    setFormDesc(task.description);
    setFormError('');
    setConfirmDelete(false);
    setBusy(false);
    setEditor({ mode: 'edit', task });
  }

  function closeEditor() {
    if (busy) return;
    setEditor(null);
    setFormError('');
    setConfirmDelete(false);
  }

  async function moveTask(task: Task, nextStage: Stage) {
    if (task.stage === nextStage) return;
    setBoardError('');
    setMovingId(task.id);
    try {
      await save({ ...task, stage: nextStage });
    } catch (err) {
      setBoardError(errorText(err, 'Could not move task.'));
    } finally {
      setMovingId(null);
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editor || busy) return;

    const title = formTitle.trim().slice(0, TITLE_MAX);
    if (!title) {
      setFormError('Title is required.');
      titleInputRef.current?.focus();
      return;
    }

    if (!formProject) {
      setFormError('Select a project.');
      return;
    }

    const description = formDesc.slice(0, DESC_MAX);
    const nextTask: Task =
      editor.mode === 'edit'
        ? {
            ...editor.task,
            project: formProject,
            stage: formStage,
            title,
            description,
          }
        : {
            id: crypto.randomUUID(),
            project: formProject,
            stage: formStage,
            title,
            description,
          };

    setBusy(true);
    setFormError('');
    try {
      await save(nextTask);
      setEditor(null);
      setConfirmDelete(false);
    } catch (err) {
      setFormError(errorText(err, 'Could not save task.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!editor || editor.mode !== 'edit' || busy) return;
    setBusy(true);
    setFormError('');
    try {
      await remove(editor.task.id);
      setEditor(null);
      setConfirmDelete(false);
    } catch (err) {
      setFormError(errorText(err, 'Could not delete task.'));
    } finally {
      setBusy(false);
    }
  }

  function handleDragStart(e: DragEvent<HTMLElement>, taskId: string) {
    setDraggedId(taskId);
    e.dataTransfer.setData('text/plain', taskId);
    e.dataTransfer.effectAllowed = 'move';
  }

  function handleDragEnd() {
    setDraggedId(null);
    setDropStage(null);
  }

  function handleColumnDragOver(e: DragEvent<HTMLDivElement>, stage: Stage) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropStage !== stage) setDropStage(stage);
  }

  function handleColumnDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropStage(null);
    }
  }

  function handleColumnDrop(e: DragEvent<HTMLDivElement>, stage: Stage) {
    e.preventDefault();
    const taskId = draggedId ?? e.dataTransfer.getData('text/plain');
    setDraggedId(null);
    setDropStage(null);
    if (!taskId) return;
    const task = visibleTasks.find((t) => t.id === taskId);
    if (!task || task.stage === stage) return;
    void moveTask(task, stage);
  }

  const dialogTitleId = `${uid}-dialog-title`;
  const projectFieldId = `${uid}-project`;
  const stageFieldId = `${uid}-stage`;
  const titleFieldId = `${uid}-title`;
  const descFieldId = `${uid}-desc`;

  return (
    <section className="okb-root" aria-label="Task board">
      <style>{`
        *, *::before, *::after { box-sizing: border-box; }
        body {
          background: var(--base,#f5f6fa);
          color: var(--copy,#171928);
          font-size: 14px;
        }
        button {
          font: inherit;
          color: inherit;
          cursor: pointer;
          background: transparent;
          border: 0;
          padding: 0;
        }
        .okb-root {
          width: 100%;
          max-width: 1500px;
          margin: 0 auto;
          color: var(--copy,#171928);
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .okb-sr-only {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
          border: 0;
        }
        .okb-alert {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 10px 14px;
          background: var(--base,#fef2f2);
          border: 1px solid #fecaca;
          border-radius: 14px;
          color: #991b1b;
          font-size: 13px;
        }
        .okb-alert-body {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }
        .okb-alert-dismiss {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 26px;
          height: 26px;
          border-radius: 8px;
          color: #991b1b;
        }
        .okb-alert-dismiss:hover {
          background: var(--edge,#fee2e2);
        }
        .okb-empty-projects {
          background: var(--panel,#ffffff);
          border: 1px solid var(--edge,#e1e4eb);
          border-radius: 14px;
          padding: 40px 24px;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          gap: 10px;
        }
        .okb-empty-icon {
          width: 44px;
          height: 44px;
          border-radius: 12px;
          background: var(--base,var(--lav,#edecfd));
          color: var(--purple,#5854df);
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .okb-empty-title {
          margin: 0;
          font-family: "Manrope Variable", "Manrope", sans-serif;
          font-size: 16px;
          font-weight: 700;
          color: var(--copy,#171928);
        }
        .okb-empty-copy {
          margin: 0;
          max-width: 420px;
          color: var(--soft,#687085);
          line-height: 1.5;
        }
        .okb-scroll {
          width: 100%;
          overflow-x: auto;
          padding-bottom: 4px;
        }
        .okb-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(230px, 1fr));
          gap: 14px;
          min-width: 700px;
        }
        .okb-col {
          background: var(--panel,#ffffff);
          border: 1px solid var(--edge,#e1e4eb);
          border-radius: 14px;
          display: flex;
          flex-direction: column;
          min-height: 360px;
          transition: border-color 120ms ease, background-color 120ms ease;
        }
        .okb-col-over {
          border-color: var(--purple,#5854df);
          background: var(--base,#f6f5fe);
        }
        .okb-col-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 12px 12px 10px;
          border-bottom: 1px solid var(--edge,#e1e4eb);
        }
        .okb-col-title-wrap {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
        }
        .okb-col-title {
          margin: 0;
          font-family: "Manrope Variable", "Manrope", sans-serif;
          font-size: 14px;
          font-weight: 700;
          color: var(--copy,#171928);
        }
        .okb-count {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 22px;
          height: 20px;
          padding: 0 7px;
          border-radius: 999px;
          background: var(--base,var(--lav,#edecfd));
          color: var(--purple,#5854df);
          font-size: 12px;
          font-weight: 600;
          font-variant-numeric: tabular-nums;
        }
        .okb-add-btn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 4px 8px;
          border-radius: 8px;
          border: 1px solid var(--edge,#e1e4eb);
          background: var(--panel,#ffffff);
          color: var(--copy,#171928);
          font-size: 12px;
          font-weight: 500;
        }
        .okb-add-btn:hover {
          border-color: var(--purple,#5854df);
          color: var(--purple,#5854df);
          background: var(--base,var(--lav,#edecfd));
        }
        .okb-list {
          padding: 10px;
          display: flex;
          flex-direction: column;
          gap: 10px;
          flex: 1;
        }
        .okb-col-empty {
          margin: 0;
          padding: 18px 12px;
          border: 1px dashed var(--edge,#e1e4eb);
          border-radius: 10px;
          color: var(--soft,#687085);
          font-size: 13px;
          text-align: center;
        }
        .okb-card {
          background: var(--panel,#ffffff);
          border: 1px solid var(--edge,#e1e4eb);
          border-radius: 12px;
          padding: 11px;
          display: flex;
          flex-direction: column;
          gap: 9px;
          transition: border-color 120ms ease, opacity 120ms ease;
        }
        .okb-card:hover {
          border-color: var(--edge,#c7cbe0);
        }
        .okb-card-dragging {
          opacity: 0.5;
          border-color: var(--purple,#5854df);
        }
        .okb-card-top {
          display: flex;
          align-items: flex-start;
          gap: 6px;
        }
        .okb-grip {
          color: var(--soft,#687085);
          flex-shrink: 0;
          margin-top: 2px;
          cursor: grab;
        }
        .okb-card-edit {
          flex: 1;
          min-width: 0;
          text-align: left;
          display: flex;
          flex-direction: column;
          gap: 4px;
        }
        .okb-card-title {
          font-weight: 600;
          color: var(--copy,#171928);
          line-height: 1.35;
          word-break: break-word;
        }
        .okb-card-edit:hover .okb-card-title {
          color: var(--purple,#5854df);
        }
        .okb-card-desc {
          color: var(--soft,#687085);
          font-size: 13px;
          line-height: 1.4;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
          word-break: break-word;
        }
        .okb-card-meta {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 6px;
        }
        .okb-project-tag {
          display: inline-flex;
          align-items: center;
          max-width: 100%;
          padding: 2px 8px;
          border-radius: 999px;
          background: var(--base,#f5f6fa);
          border: 1px solid var(--edge,#e1e4eb);
          color: var(--soft,#687085);
          font-size: 12px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .okb-status {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 2px 8px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 500;
          border: 1px solid transparent;
        }
        .okb-status-queued,
        .okb-status-running {
          background: var(--base,var(--lav,#edecfd));
          color: var(--purple,#5854df);
          border-color: #d6d4fb;
        }
        .okb-status-success {
          background: var(--edge,#e8f5f0);
          color: #188566;
          border-color: var(--edge,#c5e6db);
        }
        .okb-status-failed,
        .okb-status-interrupted {
          background: var(--base,#fef2f2);
          color: #b42318;
          border-color: #fecaca;
        }
        .okb-status-cancelled {
          background: var(--base,#f5f6fa);
          color: var(--soft,#687085);
          border-color: var(--edge,#e1e4eb);
        }
        .okb-card-actions {
          display: flex;
          align-items: center;
          gap: 6px;
          padding-top: 8px;
          border-top: 1px solid var(--base,#eef0f5);
        }
        .okb-stage-select {
          flex: 1;
          min-width: 0;
          height: 30px;
          padding: 0 8px;
          border-radius: 8px;
          border: 1px solid var(--edge,#e1e4eb);
          background: var(--panel,#ffffff);
          color: var(--copy,#171928);
          font: inherit;
          font-size: 12px;
        }
        .okb-stage-select:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }
        .okb-chip-btn {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          height: 30px;
          padding: 0 9px;
          border-radius: 8px;
          border: 1px solid var(--edge,#e1e4eb);
          background: var(--panel,#ffffff);
          color: var(--copy,#171928);
          font-size: 12px;
          font-weight: 500;
          white-space: nowrap;
        }
        .okb-chip-btn:hover {
          border-color: var(--purple,#5854df);
          color: var(--purple,#5854df);
        }
        .okb-launch-btn {
          border-color: var(--purple,#5854df);
          background: var(--base,var(--lav,#edecfd));
          color: var(--purple,#5854df);
        }
        .okb-launch-btn:hover {
          background: var(--purple,#5854df);
          color: var(--panel,#ffffff);
        }
        .okb-dialog {
          width: min(520px, calc(100vw - 24px));
          padding: 0;
          border: 1px solid var(--edge,#e1e4eb);
          border-radius: 14px;
          background: var(--panel,#ffffff);
          color: var(--copy,#171928);
        }
        .okb-dialog::backdrop {
          background: rgba(23, 25, 40, 0.36);
        }
        .okb-dialog-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 16px 18px;
          border-bottom: 1px solid var(--edge,#e1e4eb);
        }
        .okb-dialog-title {
          margin: 0;
          font-family: "Manrope Variable", "Manrope", sans-serif;
          font-size: 16px;
          font-weight: 700;
          color: var(--copy,#171928);
        }
        .okb-icon-btn {
          width: 30px;
          height: 30px;
          border-radius: 8px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          color: var(--soft,#687085);
        }
        .okb-icon-btn:hover {
          background: var(--base,#f5f6fa);
          color: var(--copy,#171928);
        }
        .okb-form {
          padding: 16px 18px 18px;
          display: flex;
          flex-direction: column;
          gap: 14px;
        }
        .okb-row {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 12px;
        }
        .okb-field {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .okb-label-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .okb-label {
          font-size: 13px;
          font-weight: 600;
          color: var(--copy,#171928);
        }
        .okb-counter {
          font-size: 12px;
          color: var(--soft,#687085);
          font-variant-numeric: tabular-nums;
        }
        .okb-input,
        .okb-textarea,
        .okb-select {
          width: 100%;
          padding: 9px 11px;
          border: 1px solid var(--edge,#e1e4eb);
          border-radius: 10px;
          background: var(--panel,#ffffff);
          color: var(--copy,#171928);
          font: inherit;
          font-size: 14px;
        }
        .okb-textarea {
          min-height: 120px;
          resize: vertical;
          line-height: 1.5;
        }
        .okb-form-error {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 9px 12px;
          border-radius: 10px;
          background: var(--base,#fef2f2);
          border: 1px solid #fecaca;
          color: #991b1b;
          font-size: 13px;
        }
        .okb-dialog-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding-top: 4px;
          flex-wrap: wrap;
        }
        .okb-foot-right,
        .okb-delete-wrap {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .okb-btn {
          height: 36px;
          padding: 0 14px;
          border-radius: 10px;
          border: 1px solid var(--edge,#e1e4eb);
          background: var(--panel,#ffffff);
          color: var(--copy,#171928);
          font-size: 13px;
          font-weight: 600;
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .okb-btn:hover:not(:disabled) {
          border-color: var(--edge,#c7cbe0);
          background: var(--base,#f5f6fa);
        }
        .okb-btn:disabled {
          opacity: 0.6;
          cursor: not-allowed;
        }
        .okb-btn-primary {
          background: var(--purple,#5854df);
          border-color: var(--purple,#5854df);
          color: var(--panel,#ffffff);
        }
        .okb-btn-primary:hover:not(:disabled) {
          background: #4844cc;
          border-color: #4844cc;
        }
        .okb-btn-danger {
          color: #b42318;
          border-color: #fecaca;
          background: var(--panel,#ffffff);
        }
        .okb-btn-danger:hover:not(:disabled) {
          background: var(--base,#fef2f2);
          border-color: #f87171;
        }
        .okb-btn-danger-solid {
          color: var(--panel,#ffffff);
          border-color: #b42318;
          background: #b42318;
        }
        .okb-btn-danger-solid:hover:not(:disabled) {
          background: #912018;
          border-color: #912018;
        }
        .okb-root button:focus-visible,
        .okb-root select:focus-visible,
        .okb-root input:focus-visible,
        .okb-root textarea:focus-visible {
          outline: 2px solid var(--purple,#5854df);
          outline-offset: 2px;
        }
        @media (max-width: 640px) {
          .okb-row {
            grid-template-columns: 1fr;
          }
          .okb-grid {
            min-width: 0;
            grid-template-columns: 1fr;
          }
          .okb-col {
            min-height: 0;
          }
        }
      `}</style>

      {boardError ? (
        <div className="okb-alert" role="alert">
          <div className="okb-alert-body">
            <AlertCircle size={16} aria-hidden="true" />
            <span>{boardError}</span>
          </div>
          <button
            type="button"
            className="okb-alert-dismiss"
            onClick={() => setBoardError('')}
            aria-label="Dismiss error"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {projects.length === 0 ? (
        <div className="okb-empty-projects" role="status">
          <span className="okb-empty-icon" aria-hidden="true">
            <FolderKanban size={22} />
          </span>
          <h2 className="okb-empty-title">No managed projects yet</h2>
          <p className="okb-empty-copy">
            Open Projects to add a project folder before creating tasks on the
            board.
          </p>
        </div>
      ) : (
        <div className="okb-scroll">
          <div className="okb-grid">
            {STAGES.map((col) => {
              const items = grouped[col.id];
              const isDropTarget = dropStage === col.id && draggedId !== null;
              return (
                <div
                  key={col.id}
                  className={`okb-col${isDropTarget ? ' okb-col-over' : ''}`}
                  data-stage={col.id}
                  onDragOver={(e) => handleColumnDragOver(e, col.id)}
                  onDragLeave={handleColumnDragLeave}
                  onDrop={(e) => handleColumnDrop(e, col.id)}
                >
                  <div className="okb-col-head">
                    <div className="okb-col-title-wrap">
                      <h2 className="okb-col-title">{col.label}</h2>
                      <span
                        className="okb-count"
                        aria-label={`${items.length} tasks in ${col.label}`}
                      >
                        {items.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="okb-add-btn"
                      onClick={() => openCreate(col.id)}
                      aria-label={`Add task to ${col.label}`}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span>Add</span>
                    </button>
                  </div>

                  <div className="okb-list">
                    {items.length === 0 ? (
                      <p className="okb-col-empty">No tasks in {col.label}</p>
                    ) : (
                      items.map((task) => {
                        const linkedRun = task.runId
                          ? runMap.get(task.runId)
                          : undefined;
                        const isActiveRun =
                          linkedRun?.status === 'running' ||
                          linkedRun?.status === 'queued';
                        const projName =
                          projectMap.get(task.project)?.name ?? task.project;
                        const stageSelectId = `${uid}-move-${task.id}`;

                        return (
                          <article
                            key={task.id}
                            className={`okb-card${draggedId === task.id ? ' okb-card-dragging' : ''}`}
                            draggable={movingId !== task.id}
                            onDragStart={(e) => handleDragStart(e, task.id)}
                            onDragEnd={handleDragEnd}
                          >
                            <div className="okb-card-top">
                              <GripVertical
                                size={15}
                                className="okb-grip"
                                aria-hidden="true"
                              />
                              <button
                                type="button"
                                className="okb-card-edit"
                                onClick={() => openEdit(task)}
                                aria-label={`Edit task: ${task.title}`}
                              >
                                <span className="okb-card-title">
                                  {task.title}
                                </span>
                                {task.description ? (
                                  <span className="okb-card-desc">
                                    {task.description}
                                  </span>
                                ) : null}
                              </button>
                            </div>

                            <div className="okb-card-meta">
                              <span className="okb-project-tag" title={projName}>
                                {projName}
                              </span>
                              {linkedRun ? (
                                <button
                                  type="button"
                                  className={`okb-status okb-status-${linkedRun.status}`}
                                  onClick={() => inspect(linkedRun.id)}
                                  aria-label={`Inspect run for ${task.title}: ${STATUS_LABEL[linkedRun.status]}`}
                                >
                                  <span>{STATUS_LABEL[linkedRun.status]}</span>
                                  <ExternalLink size={11} aria-hidden="true" />
                                </button>
                              ) : null}
                            </div>

                            <div className="okb-card-actions">
                              <label
                                htmlFor={stageSelectId}
                                className="okb-sr-only"
                              >
                                Move {task.title} to stage
                              </label>
                              <select
                                id={stageSelectId}
                                className="okb-stage-select"
                                value={task.stage}
                                disabled={movingId === task.id}
                                aria-label={`Stage for ${task.title}`}
                                onChange={(e) =>
                                  void moveTask(task, e.target.value as Stage)
                                }
                              >
                                {STAGES.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))}
                              </select>

                              {!isActiveRun ? (
                                <button
                                  type="button"
                                  className="okb-chip-btn okb-launch-btn"
                                  onClick={() => launch(task)}
                                  aria-label={`Launch worker for ${task.title}`}
                                >
                                  <Play size={12} aria-hidden="true" />
                                  <span>Launch</span>
                                </button>
                              ) : null}
                            </div>
                          </article>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <dialog
        ref={dialogRef}
        className="okb-dialog"
        aria-labelledby={dialogTitleId}
        onCancel={(e) => {
          e.preventDefault();
          closeEditor();
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            closeEditor();
          }
        }}
      >
        <div className="okb-dialog-head">
          <h2 id={dialogTitleId} className="okb-dialog-title">
            {editor?.mode === 'edit' ? 'Edit task' : 'New task'}
          </h2>
          <button
            type="button"
            className="okb-icon-btn"
            onClick={closeEditor}
            aria-label="Close task dialog"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <form className="okb-form" onSubmit={handleSubmit}>
          <div className="okb-row">
            <div className="okb-field">
              <label htmlFor={projectFieldId} className="okb-label">
                Project
              </label>
              <select
                id={projectFieldId}
                className="okb-select"
                value={formProject}
                onChange={(e) => setFormProject(e.target.value)}
                required
                disabled={busy}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
                {editor?.mode === 'edit' &&
                !projectMap.has(editor.task.project) ? (
                  <option value={editor.task.project}>
                    {editor.task.project}
                  </option>
                ) : null}
              </select>
            </div>

            <div className="okb-field">
              <label htmlFor={stageFieldId} className="okb-label">
                Stage
              </label>
              <select
                id={stageFieldId}
                className="okb-select"
                value={formStage}
                onChange={(e) => setFormStage(e.target.value as Stage)}
                disabled={busy}
              >
                {STAGES.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="okb-field">
            <div className="okb-label-row">
              <label htmlFor={titleFieldId} className="okb-label">
                Title
              </label>
              <span className="okb-counter">
                {formTitle.length}/{TITLE_MAX}
              </span>
            </div>
            <input
              ref={titleInputRef}
              id={titleFieldId}
              className="okb-input"
              type="text"
              value={formTitle}
              maxLength={TITLE_MAX}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder="Short, clear task title"
              required
              disabled={busy}
            />
          </div>

          <div className="okb-field">
            <div className="okb-label-row">
              <label htmlFor={descFieldId} className="okb-label">
                Description
              </label>
              <span className="okb-counter">
                {formDesc.length}/{DESC_MAX}
              </span>
            </div>
            <textarea
              id={descFieldId}
              className="okb-textarea"
              value={formDesc}
              maxLength={DESC_MAX}
              onChange={(e) => setFormDesc(e.target.value)}
              placeholder="Acceptance criteria, context, or notes"
              disabled={busy}
            />
          </div>

          {formError ? (
            <div className="okb-form-error" role="alert">
              <AlertCircle size={15} aria-hidden="true" />
              <span>{formError}</span>
            </div>
          ) : null}

          <div className="okb-dialog-foot">
            <div className="okb-delete-wrap">
              {editor?.mode === 'edit' ? (
                confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="okb-btn okb-btn-danger-solid"
                      onClick={() => void handleDelete()}
                      disabled={busy}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>Confirm delete</span>
                    </button>
                    <button
                      type="button"
                      className="okb-btn"
                      onClick={() => setConfirmDelete(false)}
                      disabled={busy}
                    >
                      Keep
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="okb-btn okb-btn-danger"
                    onClick={() => setConfirmDelete(true)}
                    disabled={busy}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>Delete</span>
                  </button>
                )
              ) : null}
            </div>

            <div className="okb-foot-right">
              <button
                type="button"
                className="okb-btn"
                onClick={closeEditor}
                disabled={busy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="okb-btn okb-btn-primary"
                disabled={busy}
              >
                {busy ? 'Saving...' : editor?.mode === 'edit' ? 'Save' : 'Create'}
              </button>
            </div>
          </div>
        </form>
      </dialog>
    </section>
  );
}
