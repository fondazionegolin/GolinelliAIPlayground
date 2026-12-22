from app.models.tenant import Tenant
from app.models.user import LegalDocumentAcceptance, User
from app.models.legal_document import LegalDocumentFile
from app.models.teacher_school import TeacherSchoolInvitation, TeacherSchoolMembership
from app.models.session import Class, Session, SessionModule, SessionStudent, SessionProfileOverride
from app.models.chat import ChatRoom, ChatMessage
from app.models.llm import LLMProfile, Conversation, ConversationMessage, AuditEvent, TeacherConversation, TeacherConversationMessage
from app.models.rag import RAGDocument, RAGChunk, RAGEmbedding, RAGCitation
from app.models.ml import MLDataset, MLExperiment, MLResult
from app.models.assessment import Lesson, Quiz, QuizAttempt, Badge, BadgeAward
from app.models.file import File
from app.models.task import Task, TaskSubmission, TaskStatus, TaskType, TaskInsight
from app.models.invitation import ClassTeacher, ClassInvitation, SessionTeacher, SessionInvitation
from app.models.teacherbot import Teacherbot, TeacherbotStatus, TeacherbotPublication, TeacherbotConversation, TeacherbotMessage
from app.models.teacherbot_share_link import TeacherbotShareLink, TeacherbotShareConversation, TeacherbotShareMessage
from app.models.shared_chat import SharedChatRoom, SharedChatParticipant, SharedChatMessage
from app.models.inquiry import InquirySession
from app.models.document_draft import DocumentDraft, DocumentDraftVersion, AuthenticatedWritingBatch
from app.models.session_canvas import SessionCanvas
from app.models.template_version import TenantTemplateVersion
from app.models.alert import ContentAlert
from app.models.feedback import FeedbackReport, FeedbackBoardCollaborator, FeedbackBoardConfig
from app.models.board import Board, BoardCard, BoardShare
from app.models.background_job import BackgroundJob
from app.models.ai_model import AIModel, AIModelRole, AIModelScan
from app.models.teacher_memory import TeacherMemoryItem, TeacherMemoryPrefs
from app.models.ml_image_project import MLImageProject
from app.models.notebook import Notebook
from app.models.notebook_version import NotebookVersion
from app.models.notebook_assignment import NotebookAssignment, NotebookFork
from app.models.desktop import UserDesktop, DesktopWidget, AdminDesktopWidgetTemplate
from app.models.calendar import CalendarEvent, CalendarEventTarget, SessionCalendarEvent
from app.models.voice_call import VoiceCall, VoiceCallAnalysis, VoiceCallRecording, VoiceCallRecordingSegment
from app.models.changelog import PlatformChangelogRelease
from app.models.update_mail import UpdateMail, UpdateMailDelivery
from app.models.platform_visit import PlatformVisit
from app.models.live_interaction import LiveEscapeParticipant, LiveInteraction, LiveInteractionResponse, LiveInteractionRun
from app.models.toy_lm import ToyLMJob, ToyLMJobPublication
from app.models.presentation_style import PresentationStyle
from app.models.presentation_theme import PresentationTheme
from app.models.coding import CodingAgentRun, CodingBrief, CodingBuild, CodingCollaborator, CodingPullRequest, CodingDesignSystem, CodingFile, CodingMessage, CodingProject, CodingProjectData, CodingPublication, CodingReview, CodingSiteAccount, CodingSiteFile, CodingVersion
from app.models.vibe_platform import VibePlatform, VibePlatformAsset, VibePlatformEvent, VibePlatformMember, VibePlatformRecord, VibePlatformState
from app.models.turing import TuringExperiment, TuringParticipant, TuringMessage, TuringPersona, TuringTeacherSettings
from app.models.agentic import AgenticWorkflow, AgenticWorkflowRun, AgenticNodeRun, AgenticWorkflowTable, AgenticAssistantConversation
from app.models.solid_model import SolidModel
from app.models.video_project import VideoProject
from app.models.visual_comprehension import VisualComprehensionSession
from app.models.smart_canvas import SmartCanvas  # noqa: F401
from app.models.drive import DriveItem, DriveShare

__all__ = [
    "Tenant",
    "User",
    "LegalDocumentAcceptance",
    "TeacherSchoolMembership",
    "TeacherSchoolInvitation",
    "Class",
    "Session",
    "SessionModule",
    "SessionStudent",
    "SessionProfileOverride",
    "ChatRoom",
    "ChatMessage",
    "LLMProfile",
    "Conversation",
    "ConversationMessage",
    "AuditEvent",
    "RAGDocument",
    "RAGChunk",
    "RAGEmbedding",
    "RAGCitation",
    "MLDataset",
    "MLExperiment",
    "MLResult",
    "Lesson",
    "Quiz",
    "QuizAttempt",
    "Badge",
    "BadgeAward",
    "File",
    "Task",
    "TaskSubmission",
    "TaskStatus",
    "TaskType",
    "ClassTeacher",
    "ClassInvitation",
    "SessionTeacher",
    "SessionInvitation",
    "TeacherConversation",
    "TeacherConversationMessage",
    "Teacherbot",
    "TeacherbotStatus",
    "TeacherbotPublication",
    "TeacherbotConversation",
    "TeacherbotMessage",
    "TeacherbotShareLink",
    "TeacherbotShareConversation",
    "TeacherbotShareMessage",
    "SharedChatRoom",
    "SharedChatParticipant",
    "SharedChatMessage",
    "DocumentDraft",
    "DocumentDraftVersion",
    "SessionCanvas",
    "TenantTemplateVersion",
    "ContentAlert",
    "FeedbackReport",
    "FeedbackBoardCollaborator",
    "FeedbackBoardConfig",
    "Board",
    "BoardCard",
    "BoardShare",
    "BackgroundJob",
    "AIModel",
    "AIModelScan",
    "AIModelRole",
    "TeacherMemoryItem",
    "TeacherMemoryPrefs",
    "MLImageProject",
    "Notebook",
    "NotebookVersion",
    "UserDesktop",
    "DesktopWidget",
    "AdminDesktopWidgetTemplate",
    "SessionCalendarEvent",
    "CalendarEvent",
    "VoiceCall",
    "VoiceCallRecording",
    "VoiceCallRecordingSegment",
    "VoiceCallAnalysis",
    "CalendarEventTarget",
    "PlatformChangelogRelease",
    "LiveInteraction",
    "LiveInteractionResponse",
    "LiveInteractionRun",
    "LiveEscapeParticipant",
    "ToyLMJob",
    "ToyLMJobPublication",
    "CodingAgentRun",
    "CodingBrief",
    "CodingBuild",
    "CodingCollaborator",
    "CodingPullRequest",
    "CodingDesignSystem",
    "PresentationStyle",
    "PresentationTheme",
    "CodingFile",
    "CodingMessage",
    "CodingProject",
    "CodingProjectData",
    "CodingPublication",
    "CodingSiteAccount",
    "CodingSiteFile",
    "CodingReview",
    "CodingVersion",
    "TuringExperiment",
    "TuringParticipant",
    "TuringMessage",
    "TuringPersona",
    "TuringTeacherSettings",
    "AgenticWorkflow",
    "AgenticWorkflowRun",
    "AgenticNodeRun",
    "SolidModel",
    "VideoProject",
    "VisualComprehensionSession",
    "DriveItem",
    "DriveShare",
]
from app.models.platform_setting import PlatformSetting
from app.models.school_onboarding import ItalianSchool, SchoolOnboardingInvite  # noqa: F401

from app.models.voice_lab import VoiceLabItem, VoiceLabPlaylist
from app.models import license_defaults  # noqa: F401
from app.models.document_share import DocumentShareLink
from app.models.interaction_annotation import InteractionAnnotation
