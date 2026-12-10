import { useEffect, useId, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { ProjectAnnotation, ProjectAnnotationReply, ProjectNode } from "../../lib/workspace";

type UpdateAnnotations = (update: (annotations: ProjectAnnotation[]) => ProjectAnnotation[]) => void;

function Chevron({ expanded }: { expanded: boolean }) {
  return <svg className="annotation-chevron" data-expanded={expanded} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 6 4 4 4-4" />
  </svg>;
}

function updateAnnotation(update: UpdateAnnotations, id: string, patch: Partial<ProjectAnnotation>) {
  update(items => items.map(item => {
    if (item.id !== id) return item;
    const next: ProjectAnnotation = { ...item, ...patch };
    if (next.quote === undefined) delete next.quote;
    if (next.page === undefined) delete next.page;
    if (!next.replies?.length) delete next.replies;
    return next;
  }));
}

function addAnnotationReply(update: UpdateAnnotations, id: string, body: string) {
  const reply: ProjectAnnotationReply = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString() };
  update(items => items.map(item => item.id === id ? { ...item, replies: [...(item.replies ?? []), reply], collapsed: true } : item));
}

function deleteAnnotationReply(update: UpdateAnnotations, id: string, replyId: string) {
  update(items => items.map(item => {
    if (item.id !== id) return item;
    const replies = (item.replies ?? []).filter(reply => reply.id !== replyId);
    const next: ProjectAnnotation = { ...item };
    if (replies.length) next.replies = replies;
    else delete next.replies;
    return next;
  }));
}

function formatAnnotationCount(annotations: ProjectAnnotation[]): string {
  const replied = annotations.filter(annotation => annotation.replies?.length).length;
  return replied > 0 ? `批注 · ${annotations.length} · 已回应 ${replied}` : `批注 · ${annotations.length}`;
}

function AnnotationCard({ annotation, index, disabled, onToggle, onReply, edit }: {
  annotation: ProjectAnnotation;
  index: number;
  disabled: boolean;
  onToggle: () => void;
  onReply: (body: string) => void;
  edit?: {
    onChange: (patch: Partial<ProjectAnnotation>) => void;
    onDelete: () => void;
    onDeleteReply: (replyId: string) => void;
    onJump?: (page: number) => void;
    bodyRef?: Ref<HTMLTextAreaElement>;
  };
}) {
  const region = useId();
  const [replyDraft, setReplyDraft] = useState("");
  const toggleButtonRef = useRef<HTMLButtonElement>(null);
  const replyInputRef = useRef<HTMLTextAreaElement>(null);
  const expanded = !annotation.collapsed;
  const summary = (annotation.quote?.trim() || annotation.body.trim()).split(/\r?\n/, 1)[0] || "空白批注";
  const { page } = annotation;
  const replies = annotation.replies ?? [];
  const replied = replies.length > 0;
  const canReply = !disabled && replyDraft.trim().length > 0;

  function submitReply() {
    if (disabled) return;
    const trimmed = replyDraft.trim();
    if (!trimmed) return;
    onReply(trimmed);
    setReplyDraft("");
    toggleButtonRef.current?.focus();
  }

  function handleReplyKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submitReply();
    }
  }

  return <li className="annotation-card" data-expanded={expanded} data-replied={replied ? "true" : undefined}>
    <div className="annotation-card-heading">
      {page !== undefined && edit?.onJump && <button type="button" className="annotation-page-chip" aria-label={`跳转到 PDF 第 ${page} 页`} disabled={disabled} onClick={() => edit.onJump?.(page)}>p.{page}</button>}
      <button type="button" ref={toggleButtonRef} className="annotation-card-toggle" aria-label={`${expanded ? "折叠" : "展开"}第 ${index + 1} 条批注`} aria-expanded={expanded} aria-controls={region} aria-describedby={replied ? `${region}-summary ${region}-replied` : `${region}-summary`} onClick={onToggle} disabled={disabled}>
        <span className="annotation-summary" id={`${region}-summary`} title={summary}>{summary}</span>
        {replied && <span className="annotation-replied-chip" id={`${region}-replied`}>{replies.length === 1 ? "已回应" : `已回应 · ${replies.length}`}</span>}
        <Chevron expanded={expanded} />
      </button>
      {edit && <button type="button" className="annotation-delete" aria-label={`删除第 ${index + 1} 条批注`} title="删除批注" onClick={edit.onDelete} disabled={disabled}>
        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 4h11M6 4V2.5h4V4M4 4l.8 9h6.4l.8-9M6.5 6.5v4M9.5 6.5v4" /></svg>
      </button>}
    </div>
    <div className="annotation-collapse" id={region} data-expanded={expanded} inert={!expanded}>
      <div className="annotation-collapse-inner">
        <div className="annotation-details">
          {edit ? <>
            <label className="annotation-quote">摘录<textarea value={annotation.quote ?? ""} rows={2} disabled={disabled} onChange={e => edit.onChange({ quote: e.target.value || undefined })} /></label>
            <label>批注正文<textarea ref={edit.bodyRef} value={annotation.body} rows={2} disabled={disabled} onChange={e => edit.onChange({ body: e.target.value })} /></label>
            {edit.onJump && <label className="annotation-page-field">PDF 页码<input type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} defaultValue={page} disabled={disabled} onChange={e => {
              if (e.target.validity.valid) edit.onChange({ page: e.target.value ? e.target.valueAsNumber : undefined });
            }} onBlur={e => {
              if (!e.target.validity.valid) e.target.value = page?.toString() ?? "";
            }} /></label>}
          </> : <>
            {annotation.quote && <blockquote className="annotation-quote">{annotation.quote}</blockquote>}
            <p className="annotation-body">{annotation.body}</p>
          </>}
          {replied && <ul className="annotation-replies" aria-label={`第 ${index + 1} 条批注的回应`}>
            {replies.map((reply, replyIndex) => <li key={reply.id} className="annotation-reply-item">
              <p className="annotation-reply-body">{reply.body}</p>
              {edit && <button type="button" className="annotation-reply-delete" aria-label={`删除第 ${replyIndex + 1} 条回应`} title="删除回应" disabled={disabled} onClick={() => {
                edit.onDeleteReply(reply.id);
                replyInputRef.current?.focus();
              }}>
                <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
              </button>}
            </li>)}
          </ul>}
          <form className="annotation-reply-form" aria-label={`回应第 ${index + 1} 条批注`} onSubmit={event => {
            event.preventDefault();
            submitReply();
          }}>
            <textarea ref={replyInputRef} name="reply" rows={2} value={replyDraft} placeholder="写下回应，提交后自动折叠…" aria-label="批注回应" disabled={disabled} onChange={e => setReplyDraft(e.target.value)} onKeyDown={handleReplyKeyDown} />
            <button type="submit" className="primary annotation-reply-submit" title="回应并折叠（Cmd/Ctrl + Enter）" disabled={!canReply}>回应并折叠</button>
          </form>
        </div>
      </div>
    </div>
  </li>;
}

export function AnnotationsPanel({ node, expanded, onExpandedChange, getQuote, update, onJump, disabled, toggleRef }: {
  node: ProjectNode;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  getQuote: () => string;
  update: UpdateAnnotations;
  onJump: (page: number) => void;
  disabled: boolean;
  toggleRef: Ref<HTMLButtonElement>;
}) {
  const region = useId();
  const [draft, setDraft] = useState<{ quote: string; page?: number } | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const draftBody = useRef<HTMLTextAreaElement>(null);
  const createdBody = useRef<HTMLTextAreaElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const annotations = node.annotations ?? [];
  const headingLabel = formatAnnotationCount(annotations);

  useEffect(() => { if (expanded && draft) draftBody.current?.focus(); }, [draft, expanded]);
  useEffect(() => { if (createdId) createdBody.current?.focus(); }, [createdId]);

  function startDraft() {
    if (!draft) setDraft({ quote: node.kind === "markdown" ? getQuote() : "", page: node.kind === "pdf" ? node.page : undefined });
    else if (expanded) draftBody.current?.focus();
    onExpandedChange(true);
  }

  return <section className="annotations-drawer" aria-label="文档批注" data-expanded={expanded}>
    <div className="annotations-heading">
      <button type="button" ref={toggleRef} className="annotations-toggle" aria-label={`${expanded ? "折叠" : "展开"}批注抽屉`} aria-expanded={expanded} aria-controls={region} aria-describedby={`${region}-count`} onClick={() => onExpandedChange(!expanded)}>
        <Chevron expanded={expanded} /><span id={`${region}-count`} title={headingLabel}>{headingLabel}</span>
      </button>
      <button type="button" ref={addButton} className="annotation-add" aria-label="新建批注" title="新建批注" disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={startDraft}>
        <span className="annotation-add-label">新建批注</span>
        <svg className="annotation-add-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
      </button>
    </div>
    <div className="annotations-scroll" id={region} inert={!expanded}>
      <div className="annotations-scroll-inner">
        {draft && <form className="annotation-card annotation-details annotation-draft" aria-label="新建批注表单" onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const id = crypto.randomUUID();
          const quote = String(data.get("quote"));
          const page = Number(data.get("page"));
          const annotation: ProjectAnnotation = {
            id, body: String(data.get("body")), collapsed: false, createdAt: new Date().toISOString(),
            ...(quote ? { quote } : {}), ...(page ? { page } : {}),
          };
          update(items => [annotation, ...items]);
          setDraft(null);
          setCreatedId(id);
        }}>
          <label className="annotation-quote">摘录<textarea name="quote" rows={2} defaultValue={draft.quote} disabled={disabled} /></label>
          <label>批注正文<textarea name="body" ref={draftBody} rows={2} disabled={disabled} /></label>
          {node.kind === "pdf" && <label className="annotation-page-field">PDF 页码<input name="page" type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} defaultValue={draft.page} disabled={disabled} /></label>}
          <div className="annotation-actions">
            <button type="submit" className="primary" disabled={disabled}>添加批注</button>
            <button type="button" onClick={() => { setDraft(null); addButton.current?.focus(); }}>取消</button>
          </div>
        </form>}
        {annotations.length >= 2 && <div className="annotation-actions">
          <button type="button" disabled={disabled} onClick={() => update(items => items.map(item => ({ ...item, collapsed: true })))}>全部折叠</button>
          <button type="button" disabled={disabled} onClick={() => update(items => items.map(item => ({ ...item, collapsed: false })))}>全部展开</button>
        </div>}
        {!draft && annotations.length === 0 && <p className="annotations-empty">暂无批注。</p>}
        {annotations.length > 0 && <ul className="annotation-list">
          {annotations.map((annotation, index) => <AnnotationCard key={annotation.id} annotation={annotation} index={index} disabled={disabled} onToggle={() => updateAnnotation(update, annotation.id, { collapsed: !annotation.collapsed })} onReply={body => addAnnotationReply(update, annotation.id, body)} edit={{
            onChange: patch => updateAnnotation(update, annotation.id, patch),
            onDelete: () => { update(items => items.filter(item => item.id !== annotation.id)); addButton.current?.focus(); },
            onDeleteReply: replyId => deleteAnnotationReply(update, annotation.id, replyId),
            onJump: node.kind === "pdf" ? onJump : undefined,
            bodyRef: annotation.id === createdId ? createdBody : undefined,
          }} />)}
        </ul>}
      </div>
    </div>
  </section>;
}

export function ArticleAnnotations({ annotations, onEdit, update, disabled }: {
  annotations: ProjectAnnotation[];
  onEdit: () => void;
  update: UpdateAnnotations;
  disabled: boolean;
}) {
  const region = useId();
  const [expanded, setExpanded] = useState(false);
  const headingLabel = formatAnnotationCount(annotations);

  return <section className="article-annotations" aria-label="文章批注" data-expanded={expanded}>
    <div className="annotations-heading">
      <button type="button" className="annotations-toggle" aria-label={`${expanded ? "折叠" : "展开"}文章批注`} aria-expanded={expanded} aria-controls={region} aria-describedby={`${region}-count`} onClick={() => setExpanded(!expanded)}>
        <Chevron expanded={expanded} /><span id={`${region}-count`} title={headingLabel}>{headingLabel}</span>
      </button>
      <button type="button" className="annotation-add article-annotations-edit" aria-hidden={!expanded} inert={!expanded} onClick={onEdit}>编辑批注</button>
    </div>
    <div className="annotation-collapse article-annotations-body" id={region} data-expanded={expanded} inert={!expanded}>
      <div className="annotation-collapse-inner">
        <ul className="annotation-list">
          {annotations.map((annotation, index) => <AnnotationCard key={annotation.id} annotation={annotation} index={index} disabled={disabled} onToggle={() => updateAnnotation(update, annotation.id, { collapsed: !annotation.collapsed })} onReply={body => addAnnotationReply(update, annotation.id, body)} />)}
        </ul>
      </div>
    </div>
  </section>;
}
