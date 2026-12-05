import type { CcApi } from '../../electron/preload';
export type {
  TabInfo, TabStatus, AccountsState, AccountInfo, AppState, Preset, Project, Snippet, SessionMeta,
  TranscriptItem, SearchHit, UsagePoint, NewTabRequest, UsageWindow, PermissionInfo, PermissionDecision, Settings, GitChanges, GitFile, QueueItem, QueueRequest, UsageForecast, TeamState, TeamTimeline, AgentFeed, FeedEvent, LeadMark, TimelineLane, ToolCat, SubAgentInfo, TeamTask, TeamReview, TeamBoard, TeamRole,
  AgentMode, TeamRunState, TeamStaffRow, TeamDiscussionNote, TeamRunSummary, LeadAgentStatus, AppNavigate,
  Review, ReviewFinding, ReviewVerdict, RunRecipe, RunService, RunState, RunServiceState, PreviewElement, PreviewError,
} from '../../electron/shared';

declare global { interface Window { cc: CcApi } }
export const api = window.cc;
