from app.services import vibe_api_catalog as catalog


def F(path, content):
    return {"path": path, "content": content}


def messages(found):
    return [message for _, _, message in found]


def test_unknown_apis_are_rejected_with_the_real_alternative():
    found = catalog.issues([F("App.tsx", "const r = await window.GolinelliAI.analyzeImage({image});\n"
                                         "const { chat, tts } = window.GolinelliAI;\n"
                                         "GolinelliAI.media.snap();")])
    text = "\n".join(messages(found))
    assert "GolinelliAI.analyzeImage` NON ESISTE" in text and "GolinelliAI.vision(" in text
    assert "GolinelliAI.tts` NON ESISTE" in text and "GolinelliAI.speak(" in text
    assert "GolinelliAI.media.snap` NON ESISTE" in text and "camera" in text
    assert not any("chat`" in m for m in messages(found))  # chat exists


def test_real_apis_comments_and_optional_chaining_pass():
    code = ("// GolinelliAI.fake() in a comment is ignored\n"
            "const p = (window as any)?.GolinelliAI?.platform\n"
            "await window.GolinelliAI.vision({ image, prompt: 'cosa vedi?' })\n"
            "await GolinelliAI.chatStream({ content, onToken })\n"
            "const s = 'GolinelliAI.notReal in a string'\n")
    assert catalog.issues([F("App.tsx", code)]) == []


def test_platform_runtime_restrictions_follow_the_import_graph():
    files = [F("platform.json", "{}"),
             F("App.tsx", "import Gallery from './screens/Gallery'\nexport default function App(){ return <Gallery/> }"),
             F("screens/Gallery.tsx", "export default function G(){ GolinelliAI.generateImage({prompt:'x'}); GolinelliAI.shared.get('k'); GolinelliAI.vision({image:''}); return null }"),
             F("Admin.tsx", "import { make } from './data/ai'\nexport default function A(){ make(); return null }"),
             F("data/ai.ts", "export const make = () => GolinelliAI.generateImage({prompt:'x'})")]
    found = catalog.issues(files, platform=True)
    by_file = {(path, message.split("`")[1]) for path, _, message in found}
    assert ("screens/Gallery.tsx", "GolinelliAI.generateImage") in by_file  # students never generate images
    assert ("screens/Gallery.tsx", "GolinelliAI.shared.get") in by_file      # no shared state in published platforms
    assert not any(path == "data/ai.ts" for path, _ in by_file)             # teacher panel may generate images
    assert not any("vision" in name for _, name in by_file)                  # vision works in published platforms


def test_reference_lists_every_api_with_where_it_works():
    text = catalog.reference()
    for name in catalog.CATALOG:
        assert name.split(".")[-1] in text
    assert "[solo progetti normali" in text and "SOLO in Admin.tsx" in text
    assert "camera" in catalog.capabilities(True) and "NON disponibili" in catalog.capabilities(True)


def test_demo_accounts_and_files_exist_only_in_ordinary_pages():
    code = ("const user = await GolinelliAI.auth.current()\n"
            "await GolinelliAI.auth.login({ username, password })\n"
            "const f = await GolinelliAI.files.upload(file)\n")
    assert catalog.issues([F("App.tsx", code)]) == []
    text = "\n".join(messages(catalog.issues([F("App.tsx", "await GolinelliAI.login({ username, password })\nGolinelliAI.files.save(x)")])))
    assert "GolinelliAI.auth.login(" in text and "Disponibili in files: upload, list, remove" in text
    platform = [F("platform.json", '{"collections": []}'), F("App.tsx", code)]
    text = "\n".join(messages(catalog.issues(platform, platform=True)))
    assert "GolinelliAI.auth.current` non è disponibile" in text and "platform.me()" in text
    assert "platform.upload" in text
