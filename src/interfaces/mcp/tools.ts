export const OUTPUT_FORMATS = ['text', 'markdown', 'json'] as const;
export const PRESET_NAMES = ['fast', 'deep', 'security', 'review', 'free'] as const;

export type OutputFormat = (typeof OUTPUT_FORMATS)[number];
export type PresetName = (typeof PRESET_NAMES)[number];

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties?: boolean;
  };
}

import {MANAGED_TOOL_SCHEMA,MANAGED_STATUS_SCHEMA} from '../plugin/managed-tool.js';
export const MCP_TOOLS: McpToolDef[] = [
  {name:'consilium_managed_status',description:'Read operator-configured council status and advisory lease state without launching or making network requests.',inputSchema:MANAGED_STATUS_SCHEMA},
  {name:'consilium_managed_deliberation',description:'Plan or execute a local text-only council using an operator-configured managed manifest. Execution requires explicit execute and operator enablement; no executable or model paths may be supplied by callers.',inputSchema:MANAGED_TOOL_SCHEMA},
  {
    name: 'consilium_run',
    description:
      'Run a council of expert AI agents through the OpenCode CLI. Experts analyze the task in parallel and the chair synthesizes the final answer. Progress is streamed as MCP notifications/progress when the caller supplies _meta.progressToken; only the final tool result is returned (no partial result chunks).',
    inputSchema: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          minLength: 1,
          description: 'Task for the expert council.'
        },
        experts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Expert agent names to use (default: all enabled experts).'
        },
        chair: {
          type: 'string',
          description: 'Chair agent name (default: from configuration).'
        },
        timeout_ms: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Timeout per expert in milliseconds.'
        },
        run_deadline_ms: {
          type: 'integer', minimum: 1, maximum: 86400000,
          description: 'Total execution deadline including chair (ms).'
        },
        deadline_ms: {
          type: 'integer',
          minimum: 1,
          description: 'Overall wall-clock deadline for the expert phase in milliseconds.'
        },
        local_only: {
          type: 'boolean',
          description: 'Allow only local model providers (Ollama, LM Studio, vLLM, llama.cpp, ...).'
        },
        read_only: {
          type: 'boolean',
          default: false,
          description:
            'Run experts and the chair read-only: only read/glob/grep are allowed; write, edit, shell, webfetch, subagent, skill, question and MCP tools are denied; .env files stay blocked.'
        },
        isolate: {
          type: 'boolean',
          default: false,
          description:
            'Run each agent in its own disposable git worktree under .consilium/worktrees. Requires a git repository; HEAD plus tracked uncommitted changes are visible, untracked files are not copied. Read-only rules apply inside the worktree and the worktree is removed after the run.'
        },
        output_file: {
          type: 'string',
          description: 'Optional path for saving the result (must stay inside the workspace).'
        },
        format: {
          type: 'string',
          enum: [...OUTPUT_FORMATS],
          description: 'Format used when the result is saved.'
        },
        preset: {
          type: 'string',
          description:
            'Configuration preset applied before the run: a built-in name (fast, deep, security, review, free) or a custom preset from consilium.config.json.'
        },
        consensus: {
          type: 'boolean',
          description: 'Include expert agreement analysis in the chair prompt and the report.'
        },
        findings: {
          type: 'boolean',
          description:
            'Collect structured findings (severity, category, file, line, claim, evidence, confidence) into metadata.findings.'
        },
        budget_policy: {type: 'object', description: 'Opt-in budget reservations, amounts in micro-USD', properties: {limitMicros: {type:'integer',minimum:0}, estimates:{type:'object',additionalProperties:{type:'integer',minimum:0}}, phaseModels:{type:'object',additionalProperties:{type:'array',items:{type:'string'},minItems:1,maxItems:16}}, protect:{type:'array',items:{type:'string',enum:['chair','judge']}}},required:['limitMicros','estimates'],additionalProperties:false},
        adaptive_deliberation: {type: 'boolean', description: 'Opt-in evidence-driven deliberation within rounds limit; requires findings and read_only.'},
        revision_rounds: {
          type: 'integer', minimum: 0, maximum: 2, description: 'Opt-in bounded chair revision attempts; requires judge_model.'
        },
        judge_model: {
          type: 'string', description: 'Optional post-chair review model; requires findings and read_only.'
        },
        skeptic_model: {
          type: 'string', description: 'Optional explicit provider/model for skeptical review; requires findings and read_only.'
        },
        smart_experts: {
          type: 'boolean',
          description: 'Pick 2-3 relevant experts for the task instead of running all enabled experts.'
        },
        rounds: {
          type: 'integer',
          enum: [1, 2],
          minimum: 1,
          maximum: 2,
          description:
            'Debate rounds: 1 (default, single expert round) or 2 (anonymous peer review before the chair).'
        },
        max_cost: {
          type: 'number',
          minimum: 0,
          description: 'Maximum run cost in USD. When exceeded, the chair is not started.'
        },
        fallback_models: {
          type: 'array',
          items: { type: 'string' },
          description: 'Models tried in order when an expert hits RATE_LIMITED or MODEL_UNAVAILABLE.'
        },
        session: {
          type: 'string',
          description: 'OpenCode session base id; each agent continues its own session.'
        },
        artifacts: {
          type: ['boolean', 'string'],
          description: 'Save the run to .consilium/runs (true) or to the given directory.'
        }
      },
      required: ['task']
    }
  },
  {
    name: 'consilium_replay',
    description:
      'Replay a saved council run: load a run from .consilium/runs (id or "latest"), restore its task, expert/chair models and replayable options (consensus, smart experts, fallback models, session, artifacts), then run the council again through the OpenCode CLI. Safety flags are not inferred from the artifact: pass read_only/isolate explicitly. Returns the chair synthesis, expert opinions and JSON metadata like consilium_run. Progress is streamed as MCP notifications/progress when the caller supplies _meta.progressToken; only the final tool result is returned (no partial result chunks).',
    inputSchema: {
      type: 'object',
      properties: {
        run: {
          type: 'string',
          default: 'latest',
          description: 'Saved run id or "latest".'
        },
        read_only: {
          type: 'boolean',
          default: false,
          description:
            'Run experts and the chair read-only: only read/glob/grep are allowed; write, edit, shell, webfetch, subagent, skill, question and MCP tools are denied; .env files stay blocked.'
        },
        isolate: {
          type: 'boolean',
          default: false,
          description:
            'Run each agent in its own disposable OpenCode worktree (--worktree). Read-only rules apply to the main project; worktree changes never reach it.'
        },
        artifacts: {
          type: ['boolean', 'string'],
          description:
            'Save the replayed run to .consilium/runs (true) or to the given directory inside the workspace (false disables saving).'
        },
        output_file: {
          type: 'string',
          description: 'Optional path for saving the replay result (must stay inside the workspace).'
        },
        max_cost: {
          type: 'number',
          minimum: 0,
          description: 'Maximum replay cost in USD. When exceeded, the chair is not started.'
        },
        run_deadline_ms: {
          type: 'integer', minimum: 1, maximum: 86400000,
          description: 'Total execution deadline including chair (ms).'
        },
        deadline_ms: {
          type: 'integer',
          minimum: 1,
          description: 'Overall wall-clock deadline for the replay expert phase in milliseconds.'
        },
        rounds: {
          type: 'integer',
          enum: [1, 2],
          minimum: 1,
          maximum: 2,
          description:
            'Debate rounds: 1 (single expert round) or 2 (anonymous peer review before the chair).'
        },
        findings: {
          type: 'boolean',
          description:
            'Collect structured findings into metadata.findings instead of the saved settings.'
        },
        session: {
          type: 'string',
          description: 'OpenCode session base id; overrides the session saved in the artifact.'
        },
        timeout_ms: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'Timeout per expert in milliseconds; overrides the configured timeout.'
        }
      },
      required: []
    }
  },
  {
    name: 'consilium_list_agents',
    description:
      'List configured consilium experts, the chair agent, the active config path and available presets.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'consilium_free_models',
    description:
      'List free OpenCode models discovered from provider catalogs with context length, tool support, reasoning, score and availability.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 50,
          default: 15,
          description: 'Maximum number of models to show.'
        },
        available_only: {
          type: 'boolean',
          default: false,
          description: 'Show only models marked as available.'
        },
        refresh: {
          type: 'boolean',
          default: false,
          description: 'Ignore the cache and refresh the model catalog.'
        },
        local_only: {
          type: 'boolean',
          default: false,
          description: 'Show only models from local providers (Ollama, LM Studio, vLLM, llama.cpp, ...).'
        },
        probe_local: {
          type: 'boolean',
          default: false,
          description: 'Probe local Ollama and LM Studio endpoints (2s timeout) and include their status.'
        },
        format: {
          type: 'string',
          enum: ['text', 'json'],
          default: 'text',
          description: 'Response format: a text table or a JSON payload.'
        }
      },
      required: []
    }
  },
  {
    name:'consilium_external_agents',
    description:'List operator-configured external agent routes without execution. Requires server-owned CONSILIUM_EXTERNAL_REGISTRY.',
    inputSchema:{type:'object',properties:{},required:[],additionalProperties:false}
  },
  {
    name:'consilium_external_history',
    description:'Offline advisory reliability summary over up to 100 caller-supplied external review reports. Not a correctness metric; no dispatch.',
    inputSchema:{type:'object',properties:{reports:{type:'array',maxItems:100,items:{type:'object'}}},required:['reports'],additionalProperties:false}
  },
  {
    name:'consilium_external_dispatch',
    description:'Explicitly export the supplied task to selected operator-approved external agents, with bounded parallelism. Disabled unless the server operator enables external export and the caller sets export_consent true. Results are advisory, not authenticated.',
    inputSchema:{type:'object',properties:{agent_ids:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:{type:'string',maxLength:64}},task:{type:'string',minLength:1,maxLength:32768},timeout_ms:{type:'integer',minimum:1000,maximum:600000},concurrency:{type:'integer',minimum:1,maximum:4},export_consent:{const:true}},required:['agent_ids','task','export_consent'],additionalProperties:false}
  },
  {
    name: 'consilium_inventory',
    description: 'Read-only local host RAM/CPU/NVIDIA GPU telemetry and Ollama/LM Studio model inventory on standard loopback ports. No model execution or cloud queries; returns JSON snapshot.',
    inputSchema: {type:'object',properties:{},required:[],additionalProperties:false}
  },
  {
    name: 'consilium_doctor',
    description: 'Run environment and configuration diagnostics for lv24-opencode-consilium.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'consilium_init_free',
    description:
      'Propose (dry run) or apply a free-model council setup. Apply merges agents into opencode.json and writes consilium.config.json.',
    inputSchema: {
      type: 'object',
      properties: {
        apply: {
          type: 'boolean',
          default: false,
          description: 'Write the proposal to opencode.json and consilium.config.json.'
        },
        force: {
          type: 'boolean',
          default: false,
          description: 'Overwrite existing agent models and consilium.config.json.'
        },
        confirm: {
          type: 'boolean',
          default: false,
          description: 'Required together with "force": true to confirm overwriting existing files.'
        },
        verify: {
          type: 'boolean',
          default: false,
          description: 'Probe candidate models with a tiny real request before selecting.'
        }
      },
      required: []
    }
  },
  {
    name: 'consilium_list_runs',
    description:
      'List saved council runs from .consilium/runs, newest first, with id, creation time, task, success and finding counts.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 10,
          description: 'Maximum number of runs to return.'
        }
      },
      required: []
    }
  },
  {
    name: 'consilium_get_run',
    description:
      'Read one saved council run (run.json) as JSON. Use "latest" for the newest run.',
    inputSchema: {
      type: 'object',
      properties: {
        run: {
          type: 'string',
          default: 'latest',
          description: 'Saved run id or "latest".'
        }
      },
      required: []
    }
  },
  {
    name: 'consilium_sarif',
    description:
      'Build a SARIF 2.1.0 report from a saved run. Returns JSON text, or writes it atomically to output_file inside the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        run: {
          type: 'string',
          default: 'latest',
          description: 'Saved run id or "latest".'
        },
        output_file: {
          type: 'string',
          description: 'Optional file path for the SARIF report (must stay inside the workspace).'
        }
      },
      required: []
    }
  },
  {
    name: 'consilium_diff_runs',
    description:
      'Compare two saved council runs and return the markdown diff (task, status, models, experts and final text).',
    inputSchema: {
      type: 'object',
      properties: {
        left: {
          type: 'string',
          description: 'Saved run id or "latest" for the left side.'
        },
        right: {
          type: 'string',
          description: 'Saved run id or "latest" for the right side.'
        }
      },
      required: ['left', 'right']
    }
  }
];

export const MCP_TOOL_NAMES = new Set(MCP_TOOLS.map((tool) => tool.name));

export function getMcpTools(): McpToolDef[] {
  return MCP_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: {
      type: tool.inputSchema.type,
      properties: { ...tool.inputSchema.properties },
      required: [...tool.inputSchema.required],
      ...(tool.inputSchema.additionalProperties===undefined?{}:{additionalProperties:tool.inputSchema.additionalProperties})
    }
  }));
}
