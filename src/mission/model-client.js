// SPDX-License-Identifier: MIT
// M3 model HTTP client (ADR-0041): minimal OpenAI-compatible chat call used by
// local (Ollama/vLLM/LM Studio) or external model routes selected by ModelRouter.
// No keys are logged or persisted.

export class HttpModelAdapter {
  /**
   * @param {{baseUrl: string, model: string, apiKey?: string, timeoutMs?: number, endpoint?: string, headers?: Record<string,string>, fetchImpl?: Function}} options
   */
  constructor(options = {}) {
    if (!options.baseUrl || typeof options.baseUrl !== 'string') throw new TypeError('HttpModelAdapter requires baseUrl')
    if (!options.model || typeof options.model !== 'string') throw new TypeError('HttpModelAdapter requires model')
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.model = options.model
    this.apiKey = options.apiKey ?? null
    this.timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15000
    this.endpoint = options.endpoint ?? '/chat/completions'
    this.headers = { 'content-type': 'application/json', ...(options.headers ?? {}) }
    this.fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch
    if (typeof this.fetchImpl !== 'function') throw new TypeError('HttpModelAdapter requires fetch')
  }

  /** @param {Array<{role:string,content:string}>} messages */
  async chat(messages, options = {}) {
    const url = `${this.baseUrl}${options.endpoint ?? this.endpoint}`
    const headers = { ...this.headers, ...(options.headers ?? {}) }
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`
    const body = { model: this.model, messages: Array.isArray(messages) ? messages : [], ...(Number.isFinite(options.maxTokens) ? { max_tokens: options.maxTokens } : {}), ...(Number.isFinite(options.temperature) ? { temperature: options.temperature } : {}) }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs)
    if (options.signal) { if (options.signal.aborted) controller.abort(); else options.signal.addEventListener('abort', () => controller.abort(), { once: true }) }
    try {
      const response = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal })
      const text = await response.text()
      if (!response.ok) {
        const error = new Error(`model HTTP ${response.status}: ${text.slice(0, 300)}`)
        error.code = 'MODEL_HTTP_ERROR'; error.status = response.status
        throw error
      }
      let json = null
      try { json = JSON.parse(text) } catch { const error = new Error('model returned non-JSON response'); error.code = 'MODEL_INVALID_RESPONSE'; throw error }
      const content = json?.choices?.[0]?.message?.content ?? json?.output_text ?? json?.response ?? null
      if (typeof content !== 'string') { const error = new Error('model response missing choices[0].message.content'); error.code = 'MODEL_INVALID_RESPONSE'; throw error }
      return { content, usage: json?.usage ?? null, model: json?.model ?? this.model, raw: json }
    } catch (error) {
      if (error?.name === 'AbortError' || controller.signal.aborted) {
        const timeoutError = new Error(`model request timed out after ${this.timeoutMs}ms`); timeoutError.code = 'MODEL_TIMEOUT'; timeoutError.classification = 'transient'; throw timeoutError
      }
      throw error
    } finally { clearTimeout(timeout) }
  }
}
