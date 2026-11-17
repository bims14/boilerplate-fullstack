// Aliases over the generated OpenAPI types. Never redeclare API shapes by hand:
// edit docs/openapi.yaml and run `make gen`.
import type { components } from './schema'

type S = components['schemas']

export type ApiErrorBody = S['Error']
export type PageMeta = S['PageMeta']
export type Page<T> = { items: T[]; meta: PageMeta }

export type Me = S['Me']
export type TokenResponse = S['TokenResponse']
export type RegisterRequest = S['RegisterRequest']
export type LoginRequest = S['LoginRequest']
export type User = S['User']
export type Permission = S['Permission']
export type Role = S['Role']
export type AuditEntry = S['AuditEntry']
export type Item = S['Item']
export type ItemStatus = S['ItemStatus']
export type ItemCreate = S['ItemCreate']
export type ItemUpdate = S['ItemUpdate']
export type FileMeta = S['File']
export type Job = S['Job']
export type JobStatus = S['JobStatus']
export type Readiness = S['Readiness']

export type ChatMessage = S['ChatMessage']
export type ChatRequest = S['ChatRequest']
export type ChatResponse = S['ChatResponse']
export type Usage = S['Usage']
export type Citation = S['Citation']
export type ToolCallTrace = S['ToolCallTrace']
export type AIUsageSummary = S['AIUsageSummary']
export type Tool = S['Tool']
export type MCPServer = S['MCPServer']
export type MCPTool = S['MCPTool']
export type ToolCallResult = S['ToolCallResult']
export type RagDocument = S['Document']
