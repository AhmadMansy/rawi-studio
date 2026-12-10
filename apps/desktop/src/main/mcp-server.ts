import { runMcp } from '@rawi/cli/mcp';

/* MCP server on stdio, started by MCP clients as: <Rawi Studio binary> <this file>, ELECTRON_RUN_AS_NODE=1. */
runMcp().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
