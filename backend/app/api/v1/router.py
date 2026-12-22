from fastapi import APIRouter
from app.api.v1.endpoints import podcasts, voice_lab, voice_calls
from app.api.v1.endpoints import visual_comprehension
from app.api.v1.endpoints import visual_sessions
from app.api.v1.endpoints import smart_canvas
from app.api.v1.endpoints import legal_docs

from app.api.v1.endpoints import auth, admin, admin_backend, admin_models, admin_chatbots, admin_activity, teacher_memory, ml_lab, teacher, student, chat, llm, rag, ml, assessment, files, teacherbots, admin_credits, alerts, stt, uda, media, feedback, notebooks, desktop, calendar, meshy, voice, coding, coding_site, hardware, boards, collaboration, inquiry, system_health, turing, agentic, agentic_sharing, solid_modeler, deep_research, school_onboarding, privacy, video_studio, licenses
from app.api.v1.endpoints.live_interaction import public_router as live_public_router, teacher_router as live_teacher_router, student_router as live_student_router
from app.api.v1.endpoints import toy_lm
from app.api.v1.endpoints import jobs
from app.api.v1.endpoints import drive
from app.api.v1.endpoints import platform_api
from app.api.v1.endpoints import presentation_studio
from app.api.v1.endpoints import document_shares
from app.api.v1.endpoints import teaching_protocol
from app.api.v1.endpoints import vibe_platform
from app.api.v1.endpoints import session_insights
from app.api.v1.endpoints import authenticated_writing, avatar_scenes
from app.api.v1.endpoints import admin_update_mails, admin_reports, presence

api_router = APIRouter()
api_router.include_router(avatar_scenes.router, prefix="/avatar-scenes", tags=["avatar-scenes"])
api_router.include_router(document_shares.router, prefix="/document-shares", tags=["document-shares"])
api_router.include_router(session_insights.router, prefix="/teacher", tags=["session-insights"])
api_router.include_router(authenticated_writing.router, tags=["authenticated-writing"])
api_router.include_router(teaching_protocol.router, prefix="/llm/teacher/protocol", tags=["teaching-protocol"])
api_router.include_router(voice_lab.router, prefix="/voice-lab", tags=["voice-lab"])
api_router.include_router(podcasts.router, prefix="/podcasts", tags=["podcasts"])

api_router.include_router(system_health.router, prefix="/system", tags=["system"])
api_router.include_router(auth.router, prefix="/auth", tags=["auth"])
api_router.include_router(legal_docs.public_router, prefix="/legal-docs", tags=["legal-docs"])
api_router.include_router(legal_docs.admin_router, prefix="/admin/legal-docs", tags=["admin-legal-docs"])
api_router.include_router(admin.router, prefix="/admin", tags=["admin"])
api_router.include_router(admin_backend.router, tags=["admin-backend"])
api_router.include_router(admin_update_mails.router, tags=["admin-update-mails"])
api_router.include_router(admin_models.router, prefix="/admin/models", tags=["admin-models"])
api_router.include_router(admin_chatbots.router, prefix="/admin/chatbots", tags=["admin-chatbots"])
api_router.include_router(admin_activity.router, prefix="/admin/activity", tags=["admin-activity"])
api_router.include_router(admin_reports.router, prefix="/admin/reports", tags=["admin-reports"])
api_router.include_router(presence.router, prefix="/presence", tags=["presence"])
api_router.include_router(video_studio.router, prefix="/admin/video-studio", tags=["video-studio"])
api_router.include_router(visual_comprehension.router, prefix="/admin/visual-comprehension", tags=["admin-visual-comprehension"])
api_router.include_router(visual_sessions.router, prefix="/admin/visual-comprehension/sessions", tags=["admin-visual-sessions"])
api_router.include_router(smart_canvas.router, prefix="/smart-canvases", tags=["admin-smart-canvases"])
api_router.include_router(teacher_memory.router, prefix="/teacher-memory", tags=["teacher-memory"])
api_router.include_router(ml_lab.router, prefix="/ml-lab", tags=["ml-lab"])
api_router.include_router(teacher.router, prefix="/teacher", tags=["teacher"])
api_router.include_router(student.router, prefix="/student", tags=["student"])
api_router.include_router(chat.router, prefix="/chat", tags=["chat"])
api_router.include_router(llm.router, prefix="/llm", tags=["llm"])
api_router.include_router(presentation_studio.router, prefix="/presentation-studio", tags=["presentation-studio"])
api_router.include_router(deep_research.router, prefix="/llm/teacher/deep-research", tags=["deep-research"])
api_router.include_router(inquiry.router, prefix="/llm/realtime/inquiry", tags=["inquiry"])
api_router.include_router(rag.router, prefix="/rag", tags=["rag"])
api_router.include_router(ml.router, prefix="/ml", tags=["ml"])
api_router.include_router(assessment.router, prefix="/self", tags=["self-assessment"])
api_router.include_router(files.router, prefix="/files", tags=["files"])
api_router.include_router(teacherbots.router, tags=["teacherbots"])
api_router.include_router(admin_credits.router, prefix="/credits", tags=["credits"])
api_router.include_router(alerts.router, prefix="/alerts", tags=["alerts"])
api_router.include_router(stt.router, prefix="/stt", tags=["stt"])
api_router.include_router(uda.router, tags=["uda"])
api_router.include_router(media.router, prefix="/media", tags=["media"])
api_router.include_router(feedback.router, prefix="/feedback", tags=["feedback"])
api_router.include_router(boards.router, prefix="/boards", tags=["boards"])
api_router.include_router(notebooks.router, tags=["notebooks"])
api_router.include_router(desktop.router, tags=["desktop"])
api_router.include_router(calendar.router, tags=["calendar"])
api_router.include_router(meshy.router, prefix="/meshy", tags=["meshy"])
api_router.include_router(voice.router, prefix="/voice", tags=["voice"])
api_router.include_router(voice_calls.router, tags=["voice-calls"])
api_router.include_router(live_teacher_router, prefix="/teacher", tags=["live-interaction"])
api_router.include_router(live_student_router, prefix="/student", tags=["live-interaction"])
api_router.include_router(live_public_router, prefix="/public", tags=["live-interaction-public"])
api_router.include_router(toy_lm.router, prefix="/toy-lm", tags=["toy-lm"])
api_router.include_router(coding_site.router, prefix="/coding", tags=["coding"])
api_router.include_router(coding_site.public_files_router, prefix="/coding", tags=["coding"])
api_router.include_router(coding.router, prefix="/coding", tags=["coding"])
api_router.include_router(vibe_platform.router, prefix="/vibe-platforms", tags=["vibe-platforms"])
api_router.include_router(hardware.router, prefix="/hardware", tags=["hardware"])
api_router.include_router(collaboration.router, tags=["collaboration"])
api_router.include_router(turing.router, prefix="/turing", tags=["turing-test"])
api_router.include_router(agentic.router, prefix="/agentic", tags=["agentic-workflows"])
api_router.include_router(agentic_sharing.router, prefix="/agentic", tags=["agentic-sharing"])
api_router.include_router(solid_modeler.router, prefix="/solid-modeler", tags=["solid-modeler"])
api_router.include_router(jobs.router, prefix="/jobs", tags=["background-jobs"])
api_router.include_router(drive.router, prefix="/drive", tags=["drive"])
api_router.include_router(platform_api.router, prefix="/platform-api", tags=["platform-api"])
api_router.include_router(drive.public_router, prefix="/public/drive", tags=["drive-public"])
api_router.include_router(school_onboarding.admin_router, prefix="/admin/school-onboarding", tags=["school-onboarding-admin"])
api_router.include_router(school_onboarding.public_router, prefix="/school-onboarding", tags=["school-onboarding"])
api_router.include_router(school_onboarding.owner_router, prefix="/school-owner", tags=["school-owner"])
api_router.include_router(privacy.router, prefix="/privacy", tags=["privacy"])
api_router.include_router(licenses.admin_router, prefix="/admin/licenses", tags=["licenses-admin"])
api_router.include_router(licenses.me_router, prefix="/license", tags=["license"])
