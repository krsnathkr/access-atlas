import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'node:module';
import path from 'node:path';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { chromium } from 'playwright';
import type { PageCheck } from '../shared/types.js';
import { assertSafeUrl } from './safety.js';
import { createPublicProxy } from './scanner.js';

const require = createRequire(import.meta.url);
const record = (value: unknown): Record<string, any> => value && typeof value === 'object' ? value as Record<string, any> : {};
const errorMessage = (value: unknown) => value instanceof Error ? value.message : String(value);

/** Independent Lighthouse evidence, never merged into the primary axe findings. */
export async function inspectPage(check: PageCheck, directory: string): Promise<{ summary: unknown; files: string[] }> {
  await assertSafeUrl(check.url);
  directory = path.resolve(directory);
  await mkdir(directory, { recursive: true });
  directory = await realpath(directory);
  const packageFile = require.resolve('chrome-devtools-mcp/package.json');
  const metadata = JSON.parse(await readFile(packageFile, 'utf8'));
  const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.['chrome-devtools-mcp'];
  if (!bin) throw new Error('The installed Chrome DevTools MCP package has no server executable. Run npm ci.');
  const executable = path.resolve(path.dirname(packageFile), bin);
  const proxy = await createPublicProxy();
  const args = [executable, '--experimental-structured-content', '--isolated', '--headless', '--no-usage-statistics', '--no-performance-crux',
    '--workspace', directory, '--proxy-server', proxy.server, '--chrome-arg=--proxy-bypass-list=<-loopback>',
    '--chrome-arg=--disable-quic', '--executable-path', process.env.CHROME_EXECUTABLE_PATH || chromium.executablePath()];
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  env.CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS = '1';
  const transport = new StdioClientTransport({ command: process.execPath, args, env, stderr: 'pipe', cwd: directory });
  const client = new Client({ name: 'access-atlas-local-inspector', version: '1.0.0' }, { capabilities: {} });
  let diagnostics = '';
  transport.stderr?.on('data', chunk => { diagnostics = (diagnostics + String(chunk)).slice(-12000); });
  const call = async (name: string, arguments_: Record<string, unknown>, timeout = 180000) => {
    const result = await client.callTool({ name, arguments: arguments_ }, undefined, { timeout });
    if (result.isError) {
      const detail = Array.isArray(result.content) ? result.content.map(block => record(block).text ?? '').join('\n') : '';
      throw new Error(`Chrome DevTools MCP ${name} failed: ${detail}`);
    }
    return result;
  };
  try {
    await client.connect(transport, { timeout: 30000 });
    const tools = await client.listTools();
    const names = new Set(tools.tools.map(tool => tool.name));
    for (const tool of ['new_page', 'lighthouse_audit']) if (!names.has(tool)) {
      throw new Error(`Installed Chrome DevTools MCP ${metadata.version} does not expose ${tool}. Reinstall the pinned dependencies; no substitute engine was run.`);
    }
    const opened = await call('new_page', { url: check.url, background: true, timeout: 30000, isolatedContext: 'access-atlas-inspection' }, 45000);
    await writeFile(path.join(directory, 'mcp-navigation.json'), JSON.stringify(opened, null, 2));
    const openedData = record(opened.structuredContent);
    let pages = Array.isArray(openedData.pages) ? openedData.pages.map(record) : [];
    // Current MCP exposes page IDs in structuredContent. A list fallback handles a server
    // that omits its new-page response list without parsing or trusting arbitrary page text.
    if (!pages.length && names.has('list_pages')) {
      const listed = await call('list_pages', {});
      pages = Array.isArray(record(listed.structuredContent).pages) ? record(listed.structuredContent).pages.map(record) : [];
    }
    const selected = pages.find(page => page.selected && page.url !== 'about:blank') ?? pages.find(page => page.url === check.url);
    if (!selected || typeof selected.id !== 'number') throw new Error('Chrome DevTools MCP did not identify the opened page. No audit was run against an ambiguous target.');
    if (typeof selected.url === 'string') await assertSafeUrl(selected.url);
    const result = await call('lighthouse_audit', { pageId: selected.id, mode: 'navigation', device: check.device, outputDirPath: directory });
    await writeFile(path.join(directory, 'mcp-response.json'), JSON.stringify({ mcpVersion: metadata.version, result }, null, 2));
    const reportedFiles = record(record(result.structuredContent).lighthouseResult).reports;
    if (!Array.isArray(reportedFiles) || reportedFiles.some(file => typeof file !== 'string')) throw new Error('Chrome DevTools MCP did not identify its saved Lighthouse reports.');
    const files: string[] = [path.join(directory, 'mcp-navigation.json'), path.join(directory, 'mcp-response.json')];
    for (const reportedPath of reportedFiles as string[]) {
      const file = await realpath(reportedPath);
      if (path.dirname(file) !== directory || !/\.(html|json)$/i.test(file)) throw new Error('MCP report resolved outside its inspection directory or has an unsupported type.');
      files.push(file);
    }
    // Read the full on-disk report. Inline MCP failing-node lists are deliberately capped at 10.
    let report: Record<string, any> | undefined;
    for (const file of files.filter(file => file.endsWith('.json') && !path.basename(file).startsWith('mcp-') && path.basename(file) !== 'inspection-summary.json')) {
      const candidate = JSON.parse(await readFile(file, 'utf8'));
      if (typeof candidate.lighthouseVersion === 'string' && candidate.audits && candidate.categories) { report = candidate; break; }
    }
    if (!report || !files.some(file => file.endsWith('.html'))) throw new Error('Chrome DevTools MCP did not save both full JSON and HTML Lighthouse reports.');
    if (report.runtimeError) throw new Error(`Lighthouse could not audit the page: ${report.runtimeError.message ?? report.runtimeError.code}`);
    const finalUrl = report.finalDisplayedUrl ?? report.finalUrl ?? report.requestedUrl;
    if (typeof finalUrl === 'string') await assertSafeUrl(finalUrl);
    const audits = Object.values(record(report.audits)).map(record);
    const failedAudits = audits.filter(audit => typeof audit.score === 'number' && audit.score < 1);
    const reviewAudits = audits.filter(audit => ['manual', 'informative', 'error'].includes(audit.scoreDisplayMode));
    const warnings = [
      'Independent Chrome DevTools MCP Lighthouse navigation inspection; it is separate from the primary axe scan and uses Lighthouse device emulation.',
      'This inspection covers a fresh, public initial state. It does not establish WCAG conformance or exercise interactive states.',
      ...(Array.isArray(report.runWarnings) ? report.runWarnings : []),
      ...[...proxy.blocked].map(destination => `A network destination was excluded by the public-URL safety policy: ${destination}`)
    ];
    const summary = { engine: 'Chrome DevTools MCP / Lighthouse', mcpVersion: metadata.version,
      lighthouseVersion: report.lighthouseVersion, mode: 'navigation', device: check.device,
      requestedUrl: report.requestedUrl ?? check.url, finalUrl, fetchTime: report.fetchTime,
      userAgent: report.userAgent, configSettings: report.configSettings,
      categories: report.categories, failedAudits, reviewAudits, warnings,
      fullReportImported: true, nodeListsTruncated: false };
    await writeFile(path.join(directory, 'inspection-summary.json'), JSON.stringify(summary, null, 2));
    files.push(path.join(directory, 'inspection-summary.json'));
    return { summary, files: [...new Set(files)] };
  } catch (error) {
    throw new Error(`${errorMessage(error)}${diagnostics ? `\nMCP diagnostics: ${diagnostics}` : ''}`);
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await proxy.close().catch(() => {});
  }
}
