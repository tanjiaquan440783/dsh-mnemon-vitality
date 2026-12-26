import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const inject = ['tools']

// 类型化参数（源自 Agent-Bus memory_config.py 鲜度方程）
const TYPES = {
  error: { base: 0.85, rate: 0.002, halfLife: '~500 天' },
  dispute: { base: 0.9, rate: 0.002, halfLife: '~500 天' },
  decision: { base: 0.7, rate: 0.005, halfLife: '~200 天' },
  finding: { base: 0.6, rate: 0.005, halfLife: '~200 天' },
  default: { base: 0.5, rate: 0.005, halfLife: '~200 天' },
  observation: { base: 0.4, rate: 0.02, halfLife: '~50 天' },
}

const TYPE_KEYWORDS = {
  error: ['错误', '失败', 'bug', '报错', '踩坑', '故障', 'error', 'fail'],
  dispute: ['争议', '分歧', 'dispute', 'conflict'],
  decision: ['决定', '决策', '方案', '拍板', '采用', 'decision', 'plan'],
  finding: ['发现', '洞察', '结论', 'finding', 'insight'],
  observation: ['观察', '记录', '笔记', '日志', 'note', 'log'],
}

// 检索续命与干扰惩罚参数（v0.1 仅保留模型，检索计数来源后续版本接入）
const SIMILARITY_THRESHOLD = 0.7
const ARCHIVE_THRESHOLD = 0.15
const KEEP_THRESHOLD = 0.5

function classify(text) {
  const lower = text.toLowerCase()
  for (const [type, keywords] of Object.entries(TYPE_KEYWORDS)) {
    for (const kw of keywords) {
      if (lower.includes(kw.toLowerCase())) return type
    }
  }
  return 'default'
}

function bigrams(text) {
  const set = new Set()
  for (let i = 0; i < text.length - 1; i++) set.add(text.slice(i, i + 2))
  return set
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 0
  let inter = 0
  for (const g of a) if (b.has(g)) inter++
  return inter / (a.size + b.size - inter)
}

function daysSince(iso) {
  if (!iso) return 9999
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 9999
  return Math.max(0, (Date.now() - t) / 86400000)
}

function vitality(type, iso) {
  const { base, rate } = TYPES[type] || TYPES.default
  return base * Math.exp(-rate * daysSince(iso))
}

function suggestion(score) {
  if (score < ARCHIVE_THRESHOLD) return '建议归档'
  if (score < KEEP_THRESHOLD) return '低活跃，观察'
  return '保持'
}

function parseFrontmatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return {}
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/)
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim()
  }
  return meta
}

export function apply(ctx, config) {
  const configured = config?.storageRoot
  const storageRoot = resolve(
    configured && configured.trim() !== ''
      ? configured
      : join(process.env.USERPROFILE || process.env.HOME || '.', '.mnemon'),
  )

  ctx.tools.register(defineTool({
    name: 'memory_vitality_audit',
    description: '对 dsh-mnemon 的记忆数据做只读鲜度审计：按类型化半衰期给项目档案打鲜度分、检测新旧内容冲突（干扰惩罚）、输出归档建议清单。不修改任何数据。',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      const lines = ['# mnemon 鲜度审计报告', '', `存储根：${storageRoot}`, '']

      // 1. 项目档案
      const docsDir = join(storageRoot, 'documents', 'active')
      const docs = []
      if (existsSync(docsDir)) {
        for (const name of await readdir(docsDir)) {
          if (!name.endsWith('.md')) continue
          const content = await readFile(join(docsDir, name), 'utf8').catch(() => '')
          const meta = parseFrontmatter(content)
          const body = content.replace(/^---[\s\S]*?---/, '').trim()
          const type = classify((meta.title || '') + ' ' + (meta.description || '') + ' ' + body.slice(0, 500))
          const updated = meta.updated_at || meta.created_at
          const score = vitality(type, updated)
          docs.push({ name, title: meta.title || name, type, score, days: daysSince(updated) })
        }
      }
      lines.push(`## 项目档案（${docs.length} 篇）`, '')
      if (docs.length) {
        lines.push('| 档案 | 类型 | 半衰期 | 鲜度分 | 距今 | 建议 |')
        lines.push('|---|---|---|---|---|---|')
        for (const e of docs.sort((x, y) => x.score - y.score)) {
          lines.push(`| ${e.title} | ${e.type} | ${TYPES[e.type].halfLife} | ${e.score.toFixed(2)} | ${e.days.toFixed(0)} 天 | ${suggestion(e.score)} |`)
        }
      } else {
        lines.push('- 无档案')
      }
      lines.push('')

      // 2. 干扰检测（新旧冲突）
      lines.push('## 干扰检测（双字 n-gram Jaccard ≥ 0.70 → 旧档案"已被取代"候选）', '')
      const conflicts = []
      const contents = {}
      for (const d of docs) {
        contents[d.name] = await readFile(join(docsDir, d.name), 'utf8').catch(() => '')
      }
      for (let i = 0; i < docs.length; i++) {
        for (let j = i + 1; j < docs.length; j++) {
          const a = docs[i]
          const b = docs[j]
          const sim = jaccard(bigrams(contents[a.name].slice(0, 4000)), bigrams(contents[b.name].slice(0, 4000)))
          if (sim >= SIMILARITY_THRESHOLD) {
            const older = a.days >= b.days ? a : b
            conflicts.push(`- ${a.title} ↔ ${b.title}（相似度 ${sim.toFixed(2)}）→ 已被取代候选：${older.title}`)
          }
        }
      }
      lines.push(...(conflicts.length ? conflicts : ['- 未发现高相似度档案对']))
      lines.push('')

      // 3. 运行时记忆
      const runtimeFile = join(storageRoot, 'runtime', 'memories.json')
      lines.push('## 运行时记忆', '')
      if (existsSync(runtimeFile)) {
        try {
          const raw = JSON.parse(await readFile(runtimeFile, 'utf8'))
          const entries = raw.entries || []
          lines.push(`共 ${entries.length} 条（列出最近 10 条）`, '')
          for (const e of entries.slice(-10)) {
            lines.push(`- [${e.target || 'memory'}] ${String(e.content).slice(0, 80)}（${daysSince(e.updated_at || e.created_at).toFixed(0)} 天）`)
          }
        } catch {
          lines.push('- 解析失败，跳过')
        }
      } else {
        lines.push('- 无 memories.json')
      }
      lines.push('')

      // 4. 记忆空间
      const dataDir = join(storageRoot, 'data')
      lines.push('## 记忆空间', '')
      lines.push(existsSync(dataDir) ? '- 数据目录存在；v0.1 暂不审计其内部格式，后续版本支持' : '- 尚无记忆空间数据（data/ 未创建）')
      lines.push('', '---', '本报告由只读审计生成，未修改任何数据。归档与合并建议请人工确认后执行。')
      return lines.join('\n')
    },
  }))
}
