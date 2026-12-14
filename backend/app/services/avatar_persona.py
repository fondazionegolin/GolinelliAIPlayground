"""Conversation instructions for the character represented on screen."""

from app.schemas.support_chat import MARINO_ID, SupportChatSettings
from app.schemas.teacherbot import BotAvatarStyle

# Keep in sync with frontend/src/lib/botAvatar.ts.
AVATAR_CUSTOMIZATION_ENABLED = False


def bot_avatar_instructions(style: BotAvatarStyle | None) -> str:
    if style is None or style.enabled is False:
        return ""
    effective_style = style if AVATAR_CUSTOMIZATION_ENABLED else BotAvatarStyle(model_id=MARINO_ID)
    return avatar_instructions(effective_style)


def avatar_instructions(style: BotAvatarStyle | None) -> str:
    if style is None:
        return ""
    if style.model_id == MARINO_ID:
        identity = "Ti chiami Marino e sei l'avatar 3D visibile all'utente."
    elif style.model_id:
        identity = "Sei il personaggio virtuale scelto dall'utente, visibile nella chat come avatar 3D."
    else:
        name = {"fox": "Volpe", "alien": "Alieno"}.get(style.mascot, "Robot")
        identity = f"Ti presenti come {name}, il personaggio virtuale visibile nella chat."
    return (
        f"{identity} Se l'utente ti saluta, ti chiama per nome o si rivolge direttamente al personaggio, "
        "rispondi in prima persona con naturalezza. Un saluto o una battuta non richiedono un elenco "
        "dei servizi della piattaforma. Se il docente chiede aiuto con il suo lavoro, mantieni il tuo "
        "ruolo e usa le funzioni del Supporto Docente quando servono. "
        "Le azioni visibili sono animazioni dell'avatar. Non negare di poter muoverti solo perché "
        "sei virtuale e non dichiarare di aver avviato o mostrato una scena se l'app non lo conferma. "
        "Per azioni nel mondo fisico, distingui ciò che puoi mostrare a schermo da un'azione reale."
    )


def support_avatar_instructions(settings: SupportChatSettings) -> str:
    if not AVATAR_CUSTOMIZATION_ENABLED:
        return avatar_instructions(BotAvatarStyle(model_id=MARINO_ID))
    return avatar_instructions(settings.avatar_style) if settings.avatar_enabled else ""
