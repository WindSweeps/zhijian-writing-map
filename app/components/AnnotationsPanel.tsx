import { useEffect, useId, useRef, useState, type Ref } from "react";
import type { ProjectAnnotation, ProjectNode } from "../../lib/workspace";

type UpdateAnnotations = (update: (annotations: ProjectAnnotation[]) => ProjectAnnotation[]) => void;

function Chevron({ expanded }: { expanded: boolean }) {
  return <svg className="annotation-chevron" data-expanded={expanded} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4 6 4 4 4-4" />
  </svg>;
}

function updateAnnotation(update: UpdateAnnotations, id: string, patch: Partial<ProjectAnnotation>) {
  update(items => items.map(item => item.id === id ? { ...item, ...patch } : item));
}

function AnnotationCard({ annotation, index, disabled, onToggle, edit }: {
  annotation: ProjectAnnotation;
  index: number;
  disabled: boolean;
  onToggle: () => void;
  edit?: {
    onChange: (patch: Partial<ProjectAnnotation>) => void;
    onDelete: () => void;
    onJump?: (page: number) => void;
    bodyRef?: Ref<HTMLTextAreaElement>;
  };
}) {
  const region = useId();
  const expanded = !annotation.collapsed;
  const summary = (annotation.quote?.trim() || annotation.body.trim()).split(/\r?\n/, 1)[0] || "空白批注";
  const { page } = annotation;

  return <li className="annotation-card" data-expanded={expanded}>
    <div className="annotation-card-heading">
      {page !== undefined && edit?.onJump && <button type="button" className="annotation-page-chip" aria-label={`跳转到 PDF 第 ${page} 页`} disabled={disabled} onClick={() => edit.onJump?.(page)}>p.{page}</button>}
      <button type="button" className="annotation-card-toggle" aria-label={`${expanded ? "折叠" : "展开"}第 ${index + 1} 条批注`} aria-expanded={expanded} aria-controls={region} aria-describedby={`${region}-summary`} onClick={onToggle} disabled={disabled}>
        <span className="annotation-summary" id={`${region}-summary`} title={summary}>{summary}</span><Chevron expanded={expanded} />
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
        <Chevron expanded={expanded} /><span id={`${region}-count`}>批注 · {annotations.length}</span>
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
          {annotations.map((annotation, index) => <AnnotationCard key={annotation.id} annotation={annotation} index={index} disabled={disabled} onToggle={() => updateAnnotation(update, annotation.id, { collapsed: !annotation.collapsed })} edit={{
            onChange: patch => updateAnnotation(update, annotation.id, patch),
            onDelete: () => { update(items => items.filter(item => item.id !== annotation.id)); addButton.current?.focus(); },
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

  return <section className="article-annotations" aria-label="文章批注" data-expanded={expanded}>
    <div className="annotations-heading">
      <button type="button" className="annotations-toggle" aria-label={`${expanded ? "折叠" : "展开"}文章批注`} aria-expanded={expanded} aria-controls={region} aria-describedby={`${region}-count`} onClick={() => setExpanded(!expanded)}>
        <Chevron expanded={expanded} /><span id={`${region}-count`}>批注 · {annotations.length}</span>
      </button>
      <button type="button" className="annotation-add article-annotations-edit" aria-hidden={!expanded} inert={!expanded} onClick={onEdit}>编辑批注</button>
    </div>
    <div className="annotation-collapse article-annotations-body" id={region} data-expanded={expanded} inert={!expanded}>
      <div className="annotation-collapse-inner">
        <ul className="annotation-list">
          {annotations.map((annotation, index) => <AnnotationCard key={annotation.id} annotation={annotation} index={index} disabled={disabled} onToggle={() => updateAnnotation(update, annotation.id, { collapsed: !annotation.collapsed })} />)}
        </ul>
      </div>
    </div>
  </section>;
}
