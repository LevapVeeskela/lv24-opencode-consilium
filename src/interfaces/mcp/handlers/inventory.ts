import {inspectLocalInventory} from '../../../infrastructure/inventory.js';
import {toolText,toolError,type McpToolResult} from './shared.js';
export async function toolInventory(args:Record<string,unknown>):Promise<McpToolResult>{
  if(Object.keys(args).length!==0)return toolError('consilium_inventory takes no arguments');
  return toolText(JSON.stringify(await inspectLocalInventory(),null,2));
}
