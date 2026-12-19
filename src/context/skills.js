// SPDX-License-Identifier: MIT
// Compact skill catalog helpers. Pure functions: normalize and shorten catalog
// descriptions, rank skills by a task query, and render a compact index. DSH
// currently lacks a seam to swap the built-in skill catalog wholesale, so M1
// ships these helpers for the context compiler and a future skill provider.

import { queryTerms } from './tool-catalog.js'

/** @param {unknown} text */
function normalize(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * @param {{name:string, description?:string}[]} skills
 * @param {{maxDescriptionLength?: number}} [options]
 */
export function compactSkillCatalog(skills, options = {}) {
  const max = options.maxDescriptionLength ?? 96
  return (skills ?? []).map((skill) => {
    const full = normalize(skill.description)
    return {
      name: String(skill.name),
      description: full.length > max ? full.slice(0, Math.max(0, max - 1)) + '…' : full,
      truncated: full.length > max,
    }
  })
}

/**
 * @param {{name:string, description?:string}[]} skills
 * @param {string} query
 * @param {{limit?: number}} [options]
 */
export function selectSkills(skills, query, options = {}) {
  const terms = queryTerms(query)
  const limit = options.limit ?? 5
  return (skills ?? [])
    .map((skill) => {
      const name = String(skill.name ?? '').toLowerCase()
      const desc = normalize(skill.description).toLowerCase()
      let score = 0
      for (const term of terms) {
        if (name === term) score += 12
        else if (name.includes(term)) score += 5
        if (desc.includes(term)) score += 1
      }
      return { skill, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || String(a.skill.name).localeCompare(String(b.skill.name)))
    .slice(0, limit)
    .map((entry) => entry.skill)
}

/**
 * Render a minimal one-line-per-skill index, e.g. for a system section or a
 * tool result. Never includes skill bodies.
 * @param {{name:string, description?:string}[]} skills
 * @param {{maxDescriptionLength?: number}} [options]
 */
export function renderCompactSkillIndex(skills, options = {}) {
  return compactSkillCatalog(skills, options)
    .map((skill) => `- ${skill.name}: ${skill.description}`)
    .join('\n')
}
