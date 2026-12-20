// SPDX-License-Identifier: MIT
// M2 gate G1: compact the skill catalog that DSH's built-in skill tool
// publishes into a step, without changing skill names, source metadata or the
// on-demand `skill` loader. Only the model-visible catalog text is shortened.

import { compactSkillCatalog } from './skills.js'

/**
 * Render a compact catalog text for one `skill-catalog` source entry list.
 * @param {Array<{name:string, description?:string}>} entries
 * @param {{maxDescriptionLength?: number, incomplete?: boolean}} [options]
 */
export function renderCompactSkillCatalogText(entries, options = {}) {
  const maxDescriptionLength = options.maxDescriptionLength ?? 96
  const lines = compactSkillCatalog(entries, { maxDescriptionLength })
    .map((entry) => entry.description ? `- ${entry.name}: ${entry.description}` : `- ${entry.name}`)
  const parts = [
    '<system-reminder>',
    'The following skills are available in this session (compact catalog: names with short descriptions only):',
    '',
    '<available_skills>',
    ...lines,
    '</available_skills>',
    '',
    'If the user names a skill, or the task clearly matches a short description, call the `skill` tool with the exact skill name before taking task actions. Load the skill to read its full instructions. This catalog contains summaries only; do not infer or follow a skill\'s instructions until it has been loaded.',
  ]
  if (options.incomplete) parts.push('Skill discovery was incomplete in this observation; only confirmed skills are listed.')
  parts.push('</system-reminder>')
  return parts.join('\n')
}

/**
 * Rewrite model-visible skill catalog messages in one pre-step decision.
 * Source metadata (including full entries used for the catalog digest) is kept
 * intact so DSH's built-in skill tool keeps its change detection and loading
 * behavior. Messages are frozen values, so changed messages are shallow copies.
 * @param {readonly any[]} messages
 * @param {{maxDescriptionLength?: number}} [options]
 * @returns {readonly any[]} the same array when nothing changed
 */
export function compactSkillCatalogMessages(messages, options = {}) {
  if (!Array.isArray(messages)) return messages
  let changed = false
  const out = messages.map((message) => {
    const source = message?.source
    if (!source || source.kind !== 'skill-catalog' || !Array.isArray(source.entries) || source.entries.length === 0) return message
    if (!Array.isArray(message.content)) return message
    const textIndex = message.content.findIndex((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.includes('<available_skills>'))
    if (textIndex < 0) return message
    const original = message.content[textIndex].text
    const compact = renderCompactSkillCatalogText(source.entries, {
      maxDescriptionLength: options.maxDescriptionLength ?? 96,
      incomplete: source.incomplete === true,
    })
    if (compact.length >= original.length) return message
    changed = true
    const content = message.content.map((block, index) => index === textIndex ? { ...block, text: compact } : block)
    return { ...message, content }
  })
  return changed ? out : messages
}
