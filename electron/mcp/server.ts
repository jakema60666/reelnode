/**
 * 内置 MCP (Model Context Protocol) 控制器规格与工具分发存根
 * 供 agy / Claude / Codex 直接驱动无限画布工作流。
 */
export const MCP_TOOLS = [
  { name: 'canvas_get_graph', description: '获取当前画布全部节点、连线、分组与活动 Take 状态' },
  { name: 'canvas_add_nodes', description: '批量新增节点（支持 script/text/image/video/audio/compose）' },
  { name: 'canvas_connect_edges', description: '批量连接节点并自动执行有向环路检测' },
  { name: 'script_upsert_shots', description: '新增或更新剧本分镜表的镜头行' },
  { name: 'workflow_run_batch', description: '按 Kahn 拓扑排序并发执行批量生成任务' },
  { name: 'take_select', description: '切换指定节点的 A/B Take 历史版本' },
  { name: 'export_render_mp4', description: '调用桌面端 FFmpeg filter_complex 管线导出 MP4' },
] as const;

export interface McpRequest {
  tool: string;
  params?: Record<string, unknown>;
}

export interface McpResponse {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export function createMcpDispatcher(handlers: Record<string, (p: Record<string, unknown>) => Promise<unknown> | unknown>) {
  return async function dispatch(req: McpRequest): Promise<McpResponse> {
    const fn = handlers[req.tool];
    if (!fn) return { ok: false, error: `未知 MCP 工具：${req.tool}` };
    try {
      const result = await fn(req.params || {});
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };
}
