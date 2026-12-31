import Anthropic from '@anthropic-ai/sdk';

// Todo motor tem chat(mensagens, ferramentas), no formato da API de chat da OpenAI,
// e devolve { message, input, output }: a resposta e os tokens de entrada e saída.
export class EngineRefusal extends Error {}

// Servidor local compatível com a OpenAI, como o LM Studio.
// O LM Studio liga o raciocínio por padrão. Sem ele, o modelo local acertou mais e em menos tempo.
export function createLocalEngine({ url, model, timeout = 60000 }) {
  return {
    name: 'local', model,
    async chat(messages, tools = []) {
      const res = await fetch(`${url.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, ...(tools.length && { tools }), reasoning_effort: 'none' }),
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`local: HTTP ${res.status}`);
      const data = await res.json();
      if (!data.choices?.[0]?.message) throw new Error('local: resposta vazia');
      return { message: data.choices[0].message, input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 };
    },
  };
}

// Junta os resultados seguidos em uma só mensagem e devolve as respostas do modelo sem mexer
// nos blocos dele: a API confere os de raciocínio.
function toAnthropic(messages) {
  const out = [];
  let results;
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      if (!results) out.push({ role: 'user', content: (results = []) });
      results.push({ type: 'tool_result', tool_use_id: m.tool_call_id, content: m.content, ...(m.failed && { is_error: true }) });
      continue;
    }
    results = null;
    out.push({ role: m.role, content: m.blocks ?? m.content });
  }
  // A API exige que a conversa comece por ela, não pelo assistente.
  while (out[0]?.role === 'assistant') out.shift();
  return out;
}

export function createClaudeEngine({ key, model, baseURL, timeout = 60000 }) {
  const client = new Anthropic({ apiKey: key, timeout, maxRetries: 1, ...(baseURL && { baseURL }) });
  return {
    name: 'nuvem', model,
    async chat(messages, tools = []) {
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      let r;
      try {
        r = await client.messages.create({
          model, max_tokens: 16000, output_config: { effort: 'medium' },
          ...(system && { system }),
          ...(tools.length && { tools: tools.map(({ function: f }) => ({ name: f.name, description: f.description, input_schema: f.parameters })) }),
          messages: toAnthropic(messages),
        });
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) throw new Error('nuvem: a chave foi recusada');
        if (e instanceof Anthropic.RateLimitError) throw new Error('nuvem: limite de uso atingido');
        if (e instanceof Anthropic.APIConnectionError) throw new Error(`nuvem: sem conexão (${e.message})`);
        if (e instanceof Anthropic.APIError) throw new Error(`nuvem: HTTP ${e.status} (${e.error?.error?.message ?? e.message})`);
        throw e;
      }
      if (r.stop_reason === 'refusal') throw new EngineRefusal(`nuvem: pedido recusado (${r.stop_details?.category ?? 'sem categoria'})`);
      // Qualquer outra parada pode deixar uma função pela metade: nada dela pode rodar.
      if (!['end_turn', 'stop_sequence', 'tool_use'].includes(r.stop_reason)) throw new Error(`nuvem: resposta interrompida (${r.stop_reason})`);
      const calls = r.stop_reason === 'tool_use' ? r.content.filter((b) => b.type === 'tool_use') : [];
      return {
        message: {
          content: r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
          ...(calls.length && { tool_calls: calls.map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } })) }),
          blocks: r.content,
        },
        input: r.usage.input_tokens + (r.usage.cache_creation_input_tokens ?? 0) + (r.usage.cache_read_input_tokens ?? 0),
        output: r.usage.output_tokens,
      };
    },
  };
}

// O mesmo ajuste vale para o CRM e para a medição. missing diz o que falta no .env.
export function enginesFromEnv(env, { timeout } = {}) {
  const local = { url: env.LLM_LOCAL_URL, model: env.LLM_LOCAL_MODEL, timeout };
  const cloud = { key: env.LLM_NUVEM_KEY, model: env.LLM_NUVEM_MODEL || 'claude-haiku-5-5', timeout };
  return {
    local: local.url && local.model ? createLocalEngine(local) : undefined,
    cloud: cloud.key ? createClaudeEngine(cloud) : undefined,
    missing: { local: [!local.url && 'LLM_LOCAL_URL', !local.model && 'LLM_LOCAL_MODEL'].filter(Boolean), nuvem: cloud.key ? [] : ['LLM_NUVEM_KEY'] },
  };
}
