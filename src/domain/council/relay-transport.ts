export type RelayTool = 'relay_create_thread' | 'relay_post' | 'relay_read' | 'relay_set_status' | 'relay_list_threads';
export type RelayTransport = (tool: RelayTool, args: Record<string, unknown>, timeoutMs: number, signal?:AbortSignal) => Promise<unknown>;
