/**
 * Facts for the RAG block on the Testing page.
 * Counts are read from the committed report files. Do not hard-code a second copy.
 */
import reportJson from '../../evals/reports/rag-latest.json' with { type: 'json' }
import geminiJson from '../../evals/reports/rag-gemini-latest.json' with { type: 'json' }
import { formatMeasuredAt } from './engineeringFacts.ts'

export interface RagReportCase {
  id: string
  business: string
  question: string
  unanswerable: boolean
  rank: number | null
  hitAtK: boolean
  citedDocIds: string[]
  citationCorrect: boolean | null
  refusalCorrect: boolean | null
  decision: string
  generation?: string
}

export interface RagReport {
  measured_at: string
  mode: string
  generation: string
  calls_provider: boolean
  provider: string | null
  model: string | null
  note: string
  generated_count?: number
  provider_errors?: number
  node: string
  os: string
  questions_file: string
  what_this_measures: string
  k: number
  questions: number
  answerable: number
  unanswerable: number
  hit_at_k: { hits: number; n: number; k: number }
  mrr: { value: number | null; n: number }
  citation_correct: { correct: number; n: number }
  refusal_accuracy: { correct: number; n: number }
  per_business: Array<{
    business: string
    documents: number
    chunks: number
    hit_at_k: { hits: number; n: number }
    mrr: number | null
    citation_correct: { correct: number; n: number }
    refusal_accuracy: { correct: number; n: number }
  }>
  cases: RagReportCase[]
  definitions: {
    hit_at_k: string
    mrr: string
    citation_correct: string
    refusal_accuracy: string
  }
}

export const ragReport = reportJson as RagReport
export const geminiRagReport = geminiJson as RagReport

/** Answerable questions whose wording came from the model, counted from the file. */
export function modelGeneratedCount(report: RagReport): { generated: number; answerable: number } {
  if (typeof report.generated_count === 'number') {
    return { generated: report.generated_count, answerable: report.answerable }
  }
  let generated = 0
  let answerable = 0
  for (const c of report.cases) {
    if (c.unanswerable) continue
    answerable++
    if (c.generation === 'model') generated++
  }
  return { generated, answerable }
}

export interface RagViewModel {
  title: string
  detail: string
  sourceFile: string
  measuredLine: string
  what: string
  hitLabel: string
  hitValue: string
  mrrLabel: string
  mrrValue: string
  mrrNote: string
  citeLabel: string
  citeValue: string
  refusalLabel: string
  refusalValue: string
  questionsLine: string
  modelLine: string
  generatedLine: string
}

export function ragView(report: RagReport, sourceFile = 'evals/reports/rag-latest.json'): RagViewModel {
  const realGemini = report.mode === 'gemini' && report.calls_provider
  const realGroq = report.mode === 'groq' && report.calls_provider
  const title = realGemini ? 'Real LLM (Gemini free tier)' : realGroq ? 'Real LLM (Groq free tier)' : report.mode === 'mock' ? 'Mock model RAG eval' : 'Offline extractive'
  const detail = realGemini || realGroq
    ? `Retrieval still ran locally. ${report.note}`
    : report.mode === 'mock'
      ? `Grounded answers were phrased by the mock client. No network call. ${report.note}`
      : `Extractive answers over a local index. No language model was called. ${report.note}`
  const counts = modelGeneratedCount(report)
  const generatedLine = realGemini || realGroq ? `${counts.generated}/${counts.answerable} answers model-generated` : 'No model was called. Answers are the cited notes.'
  return {
    title,
    detail,
    sourceFile,
    measuredLine: `${formatMeasuredAt(report.measured_at)} on ${report.os}, ${report.node}.`,
    what: report.what_this_measures,
    hitLabel: `Hit@${report.hit_at_k.k}`,
    hitValue: `${report.hit_at_k.hits}/${report.hit_at_k.n}`,
    mrrLabel: 'MRR',
    mrrValue: report.mrr.value === null ? 'n/a' : String(report.mrr.value),
    mrrNote: `answerable n=${report.mrr.n}`,
    citeLabel: 'Citations correct',
    citeValue: `${report.citation_correct.correct}/${report.citation_correct.n}`,
    refusalLabel: 'Refusals correct',
    refusalValue: `${report.refusal_accuracy.correct}/${report.refusal_accuracy.n}`,
    questionsLine: `${report.questions} labelled questions, ${report.answerable} answerable and ${report.unanswerable} unanswerable, across ${report.per_business.length} businesses. File: ${report.questions_file}.`,
    modelLine: report.model ? `Model ${report.model}` : 'No model',
    generatedLine,
  }
}

export function ragCopyStrings(model: RagViewModel): string[] {
  return [model.title, model.detail, model.sourceFile, model.measuredLine, model.what, model.hitLabel, model.hitValue, model.mrrLabel, model.mrrValue, model.mrrNote, model.citeLabel, model.citeValue, model.refusalLabel, model.refusalValue, model.questionsLine, model.modelLine, model.generatedLine]
}

export function caseMiss(c: RagReportCase): boolean {
  if (c.unanswerable) return c.refusalCorrect !== true
  return !c.hitAtK || c.citationCorrect !== true
}
