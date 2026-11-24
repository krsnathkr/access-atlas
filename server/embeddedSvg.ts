import axe, { type AxeResults, type CrossTreeSelector, type Result, type RunOptions } from 'axe-core';
import type { Frame } from 'playwright';

const resultGroups = ['violations', 'incomplete', 'passes', 'inapplicable'] as const;

export type EmbeddedSvgAudit =
  | { status: 'audited'; url: string; ownerPath: CrossTreeSelector[]; results: AxeResults }
  | { status: 'unavailable'; url: string; reason: string };

async function frameOwnerPath(frame: Frame, signal: AbortSignal): Promise<CrossTreeSelector[]> {
  const path: CrossTreeSelector[] = [];
  for (let current: Frame | null = frame; current?.parentFrame(); current = current.parentFrame()) {
    signal.throwIfAborted();
    const handle = await current.frameElement();
    try {
      const selectors = await handle.evaluate((owner, isSvgObject) => {
        if (isSvgObject && !(owner instanceof HTMLObjectElement)) {
          throw new Error('The SVG requires an object element.');
        }
        if (!(owner instanceof Element)) throw new Error('The embedded document has no frame owner element.');
        const path: string[] = [];
        for (let node: Element = owner; ;) {
          const root = node.getRootNode();
          if (!node.isConnected || !(root instanceof Document || root instanceof ShadowRoot)) {
            throw new Error('The embedded document has no attached frame owner.');
          }
          const segments: string[] = [];
          let selector = '';
          for (let candidate: Element | null = node; candidate; candidate = candidate.parentElement) {
            const { localName, namespaceURI } = candidate;
            if (candidate.id) {
              const idPath = ['#' + CSS.escape(candidate.id), ...segments].join(' > ');
              const matches = root.querySelectorAll(idPath);
              if (matches.length === 1 && matches[0] === node) {
                selector = idPath;
                break;
              }
            }
            const siblings = Array.from(candidate.parentNode?.children ?? []);
            const peers = siblings.filter(sibling => sibling.localName === localName && sibling.namespaceURI === namespaceURI);
            const tag = CSS.escape(localName);
            const part = peers.length > 1 ? tag + ':nth-of-type(' + (peers.indexOf(candidate) + 1) + ')' : tag;
            segments.unshift(part);
            const tagPath = segments.join(' > ');
            const matches = root.querySelectorAll(tagPath);
            if (matches.length === 1 && matches[0] === node) {
              selector = tagPath;
              break;
            }
          }
          if (!selector) throw new Error('The embedded document frame owner cannot be uniquely selected.');
          path.unshift(selector);
          if (root instanceof Document) return path;
          if (root.mode !== 'open' || root.host.shadowRoot !== root) {
            throw new Error('The embedded document frame owner is inside an unavailable shadow root.');
          }
          node = root.host;
        }
      }, current === frame);
      const [first, second, ...nested] = selectors;
      path.unshift(second ? [first, second, ...nested] : first);
    } finally {
      await handle.dispose();
    }
  }
  if (!path.length) throw new Error('The SVG must be embedded in a page.');
  return path;
}

function scopeRule<T extends Result>(rule: T, ownerPath: CrossTreeSelector[]): T {
  return {
    ...rule,
    nodes: rule.nodes.map(node => {
      const checks = (group: typeof node.all) => group.map(check => ({
        ...check,
        ...(check.relatedNodes && { relatedNodes: check.relatedNodes.map(related => ({
          ...related, target: [...ownerPath, ...related.target],
        })) }),
      }));
      return {
        ...node,
        target: [...ownerPath, ...node.target],
        any: checks(node.any),
        all: checks(node.all),
        none: checks(node.none),
      };
    }),
  };
}

async function auditSvg(frame: Frame, url: string, tags: string[], signal: AbortSignal): Promise<EmbeddedSvgAudit> {
  if (frame.childFrames().length > 0) throw new Error('The SVG contains a nested document that could not be audited.');
  const ownerPath = await frameOwnerPath(frame, signal);
  signal.throwIfAborted();
  const documentHandle = await frame.evaluateHandle(() => document);
  try {
    const ready = await documentHandle.evaluate(doc => doc.contentType === 'image/svg+xml'
      && doc.documentElement.localName === 'svg'
      && doc.documentElement.namespaceURI === 'http://www.w3.org/2000/svg'
      && doc.readyState === 'complete');
    if (!ready) throw new Error('The embedded document is not a fully loaded SVG.');
    signal.throwIfAborted();
    await frame.evaluate(axe.source);
    signal.throwIfAborted();
    const options: RunOptions = {
      runOnly: { type: 'tag', values: tags },
      iframes: false,
      preload: { assets: ['media'] },
      resultTypes: [...resultGroups],
    };
    const results = await frame.evaluate(async ({ doc, options, groups, version }) => {
      if (document !== doc) throw new Error('The SVG navigated before it could be audited.');
      const engine = (window as Window & { axe?: typeof axe }).axe;
      if (engine?.version !== version) throw new Error('The accessibility engine is unavailable in the SVG.');
      engine.configure({ branding: { application: 'playwright' } });
      const results = await engine.run(doc, options);
      const targets = new Map<string, CrossTreeSelector[]>();
      for (const group of groups) {
        for (const rule of results[group]) for (const node of rule.nodes) {
          targets.set(JSON.stringify(node.target), node.target);
          for (const check of [...node.any, ...node.all, ...node.none]) {
            for (const related of check.relatedNodes ?? []) targets.set(JSON.stringify(related.target), related.target);
          }
        }
      }
      for (const target of targets.values()) {
        const part = target[0];
        if (target.length !== 1 || !part) throw new Error('An SVG result has an unavailable target.');
        let root: Document | ShadowRoot = doc;
        const selectors = typeof part === 'string' ? [part] : part;
        if (!selectors.length) throw new Error('An SVG result has an empty selector.');
        for (let index = 0; index < selectors.length; index++) {
          const matches: NodeListOf<Element> = root.querySelectorAll(selectors[index]);
          if (matches.length !== 1) throw new Error('An SVG result target cannot be uniquely selected.');
          if (index < selectors.length - 1) {
            const shadow: ShadowRoot | null = matches[0].shadowRoot;
            if (!shadow) throw new Error('An SVG result target is inside an unavailable shadow root.');
            root = shadow;
          }
        }
      }
      return results;
    }, { doc: documentHandle, options, groups: resultGroups, version: axe.version });
    signal.throwIfAborted();
    const currentOwner = await frameOwnerPath(frame, signal);
    const sameDocument = await frame.evaluate(doc => document === doc, documentHandle);
    if (!sameDocument || results.url !== url || frame.url() !== url || JSON.stringify(currentOwner) !== JSON.stringify(ownerPath)) {
      throw new Error('The SVG or its frame owner changed during the audit.');
    }
    if (frame.childFrames().length > 0) throw new Error('The SVG contains a nested document that could not be audited.');
    for (const group of resultGroups) results[group] = results[group].map(rule => scopeRule(rule, ownerPath));
    return { status: 'audited', url, ownerPath, results };
  } finally {
    await documentHandle.dispose();
  }
}

/** Audits the loaded SVG in its own browsing context and scopes results to the parent page. */
export async function auditEmbeddedSvgObject(frame: Frame, tags: string[], timeoutMs: number): Promise<EmbeddedSvgAudit> {
  const url = frame.url();
  const controller = new AbortController();
  const unavailable = (reason: string): EmbeddedSvgAudit => ({ status: 'unavailable', url, reason });
  if (timeoutMs <= 0) return unavailable('The embedded SVG audit exceeded its time limit.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<EmbeddedSvgAudit>(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(unavailable('The embedded SVG audit exceeded its time limit.'));
      }, timeoutMs);
    });
    return await Promise.race([auditSvg(frame, url, tags, controller.signal), deadline]);
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}
