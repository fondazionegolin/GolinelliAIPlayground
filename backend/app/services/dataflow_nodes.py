"""Typed node catalogue and executors for the Agentic Beta dataflow studio.

Values crossing the API boundary are deliberately JSON serialisable.  A table is
represented as ``{"columns": [...], "rows": [{...}]}``; trained sklearn models
are scoped to the current process and referenced by an opaque handle.
"""
from __future__ import annotations

import ast
import csv
import json
import keyword
import math
import re
import unicodedata
import uuid
from io import StringIO
from dataclasses import dataclass
from typing import Any, Awaitable, Callable

import numpy as np
import pandas as pd


DEFAULT_EXIT_PHRASES = "grazie, ok basta, basta così, sono soddisfatto, ho capito, fine, ciao"
# contiene = una delle parole (CSV); uguale = coincide con uno dei valori (CSV); verifica_ai = giudizio LLM sul criterio;
# vero_falso = il valore collegato è già un booleano/esito.
REPEAT_MODES = ("contiene", "uguale", "verifica_ai", "vero_falso", "sempre")

NodeHandler = Callable[[dict[str, Any], dict[str, Any], dict[str, Any]], Awaitable[dict[str, Any]]]
MODEL_STORE: dict[str, Any] = {}
VARIABLE_PATTERN = re.compile(r"\$([A-Za-z_]\w*)")


def interpolate_variables(text: Any, variables: dict[str, Any]) -> str:
    """Replace ``$nome_variabile`` with the matching saved chat variable."""
    return VARIABLE_PATTERN.sub(lambda match: str(variables.get(match.group(1), match.group(0))), str(text))


def port(name: str, data_type: str, label: str | None = None, required: bool = True) -> dict[str, Any]:
    return {"name": name, "type": data_type, "label": label or name, "required": required}


def param(name: str, kind: str, label: str, default: Any = None, **extra: Any) -> dict[str, Any]:
    return {"name": name, "type": kind, "label": label, "default": default, **extra}


def spec(node_id: str, label: str, category: str, inputs: list[dict[str, Any]], outputs: list[dict[str, Any]],
         params: list[dict[str, Any]] | None = None, description: str = "", cache: str = "auto") -> dict[str, Any]:
    return {"id": node_id, "label": label, "category": category, "inputs": inputs, "outputs": outputs,
            "params": params or [], "description": description, "cachePolicy": cache}


AI_TRANSFORM_TASKS = {
    "custom": "Segui solo le istruzioni date dall'utente.",
    "image_prompt": "Trasforma l'input in UN prompt ottimizzato per un generatore di immagini: soggetto, stile, composizione, luce, dettagli. Restituisci solo il prompt, senza virgolette né spiegazioni.",
    "summarize": "Riassumi l'input in modo chiaro e fedele.",
    "translate": "Traduci l'input nella lingua richiesta mantenendo formattazione e tono.",
    "extract_table": "Estrai dall'input una tabella. Restituisci esclusivamente un array JSON di oggetti con chiavi coerenti, senza markdown.",
    "prompt_table": 'Genera una lista di prompt per un generatore di immagini, uno per riga, tutti diversi tra loro (soggetti, stili, composizioni varie) e coerenti con la richiesta dell\'utente. Restituisci esclusivamente un array JSON di oggetti {"prompt": str}, senza markdown. Se l\'utente non indica quanti, genera 5 prompt.',
    "make_slides": 'Crea una presentazione dall\'input. Restituisci esclusivamente un array JSON di slide {"title": str, "bullets": [str, ...]}, senza markdown.',
    "make_quiz": 'Crea un quiz a risposta multipla dall\'input. Restituisci esclusivamente un array JSON di {"type": "mcq", "question": str, "options": [str, str, str, str], "correct_option": int}, senza markdown.',
}


# Text understanding tasks: labels used when the user gives none (Dataflow «Genera testi etichettati» / «Analizza testi con AI»).
TEXT_TASK_LABELS = {
    "sentiment": ["positivo", "negativo", "neutro"],
    "emotion": ["gioia", "tristezza", "rabbia", "paura", "sorpresa", "disgusto", "nessuna"],
    "topic": ["scuola", "sport", "tecnologia", "ambiente", "cultura"],
    "intent": ["domanda", "richiesta", "lamentela", "ringraziamento", "saluto"],
    "spam": ["spam", "non_spam"],
    "toxicity": ["rispettoso", "offensivo"],
    "custom": [],
}
TEXT_TASK_MEANING = {
    "sentiment": "il sentiment (opinione positiva, negativa o neutra) espresso dal testo",
    "emotion": "l'emozione principale espressa dal testo",
    "topic": "l'argomento principale del testo",
    "intent": "l'intento comunicativo di chi scrive",
    "spam": "se il messaggio è spam (pubblicità indesiderata, truffa) oppure no",
    "toxicity": "se il testo è rispettoso oppure offensivo verso qualcuno",
    "custom": "la categoria indicata dalle istruzioni",
}
# Free-text analyses: the answer is not one of a fixed set of labels.
TEXT_FREE_TASKS = {
    "language": "la lingua in cui è scritto il testo (nome in italiano, es. «inglese»)",
    "entities": "le entità nominate nel testo, nel formato «persone: …; luoghi: …; organizzazioni: …; date: …» (ometti i gruppi vuoti; «nessuna» se non ce ne sono)",
    "keywords": "da 2 a 5 parole chiave del testo, separate da virgole",
}

STOPWORDS = set("""
a ad agli ai al alla alle allo anche ancora avere aveva c che chi ci con cosa cui da dagli dai dal dalla dalle dallo degli dei del della delle dello di
dove e è ed era essere fa fra gli ha hai hanno ho i il in io la le lei li lo loro lui ma mi mia mie miei mio molto ne negli nei nel nella nelle
nello noi non nostro o per perché più poi quando quanto quella quelle quelli quello questa queste questi questo se sei si sia siamo siete sono
sto su sua sue sui sul sulla sulle suo suoi ti tra tu tua tue tuo tuoi tutti tutto un una uno vi voi già così solo stato
the and of to in is it that this for on with as was are be at by an or from but not have has had you he she they we i my me your our their its
""".split())


def text_task_labels(task: str, raw: Any) -> list[str]:
    """Labels chosen by the user (comma separated) or the default ones of the task, without duplicates."""
    labels = [item.strip() for item in str(raw or "").split(",") if item.strip()] or list(TEXT_TASK_LABELS.get(task, []))
    return list(dict.fromkeys(labels))


NODE_SPECS = [
    spec("ai.generate_dataset", "Genera dataset con AI", "Sorgenti", [], [port("table", "TABLE"), port("metadata", "METRICS")], [
        param("prompt", "CODE", "Descrizione dataset", "Dataset realistico sui consumi energetici mensili di edifici scolastici"),
        param("columns", "STRING", "Colonne richieste", "mese,studenti,kwh,costo_euro"),
        param("rows", "INTEGER", "Numero righe", 30, min=5, max=300),
        param("provider", "STRING", "Provider (opzionale)", ""),
        param("model", "STRING", "Modello (opzionale)", ""),
    ], "Genera una tabella coerente tramite un modello LLM configurato in GOLIAI; viene salvata automaticamente nella libreria dataset.", "never"),
    spec("data.saved_dataset", "Dataset salvato", "Sorgenti", [], [port("table", "TABLE")],
         [param("dataset_id", "DATASET", "Dataset", "")], "Riusa un dataset già generato o caricato in precedenza, senza rigenerarlo.", "never"),
    spec("data.custom_input", "Tabella manuale", "Sorgenti", [], [port("table", "TABLE")],
         [param("data", "CODE", "Dati JSON/CSV (o carica un file)", "[{\"x\": 1, \"y\": 2}]")], "Crea una tabella da dati inseriti manualmente o da un file CSV/JSON caricato."),
    spec("csv.synthetic", "Dataset sintetico", "Sorgenti", [], [port("table", "TABLE")], [
        param("kind", "SELECT", "Tipo", "regression", options=["regression", "classification", "blobs", "moons", "circles"]),
        param("samples", "INTEGER", "Righe", 100, min=10, max=5000), param("features", "INTEGER", "Feature", 3, min=2, max=20),
        param("seed", "INTEGER", "Seed", 42)], "Genera dati riproducibili per esperimenti ML."),
    spec("math.numeric_input", "Valore numerico", "Sorgenti", [], [port("value", "ANY")],
         [param("value", "NUMBER", "Valore", 0)], "Immette un numero nel flusso."),
    spec("data.new_table", "Nuova tabella da input", "Sorgenti", [port("table", "TABLE", "Dati in ingresso")], [port("table", "TABLE")], [
        param("columns", "COLUMNS", "Colonne da copiare (vuoto = tutte, nell'ordine scelto)", ""),
        param("rename", "STRING", "Rinomina (vecchio:nuovo, separati da virgola)", "", required=False),
        param("title", "STRING", "Nome della nuova tabella", "Nuova tabella"),
        param("save_to_library", "BOOLEAN", "Salva nella libreria dataset", False)],
        "Materializza in una nuova tabella i dati arrivati da un altro nodo (es. dopo Seleziona colonne); può riordinare, rinominare e salvare in libreria.", "never"),
    spec("data.select", "Seleziona colonne", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("mode", "SELECT", "Modalità", "include", options=["include", "exclude"]), param("columns", "COLUMNS", "Colonne", "")], "Include o esclude colonne."),
    spec("data.filter", "Filtra righe", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")],
         [param("expression", "CODE", "Espressione pandas (vuota = nessun filtro)", "")], "Filtra una tabella con una query, es. eta > 18 and citta == 'Bologna'."),
    spec("data.rename_columns", "Rinomina colonne", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")],
         [param("rename", "STRING", "Rinomina (vecchio:nuovo, separati da virgola)", "")], "Cambia il nome di una o più colonne."),
    spec("data.sort", "Ordina righe", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("column", "COLUMN", "Colonna", ""), param("order", "SELECT", "Ordine", "ascending", options=["ascending", "descending"]),
        param("limit", "INTEGER", "Tieni prime N righe (0 = tutte)", 0, min=0)], "Ordina la tabella per una colonna, opzionalmente tenendo le prime N righe."),
    spec("data.group_by", "Raggruppa e aggrega", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("group_column", "COLUMN", "Raggruppa per", ""), param("value_columns", "COLUMNS", "Colonne da aggregare (vuoto = numeriche)", ""),
        param("aggregation", "SELECT", "Aggregazione", "mean", options=["mean", "sum", "count", "min", "max", "median"])], "Crea una tabella riassuntiva per gruppo (media, somma, conteggio…)."),
    spec("data.compute_column", "Colonna calcolata", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("name", "STRING", "Nome nuova colonna", "nuova_colonna"), param("expression", "CODE", "Formula (es. costo_euro / kwh)", "")],
        "Aggiunge una colonna calcolata a partire dalle altre."),
    spec("data.dropna", "Rimuovi mancanti", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")],
         [param("how", "SELECT", "Regola", "any", options=["any", "all"])], "Rimuove righe con valori mancanti."),
    spec("data.transform", "Trasforma dati", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("operation", "SELECT", "Operazione", "standardize", options=["standardize", "minmax", "robust", "log", "sqrt", "fillna"]),
        param("columns", "COLUMNS", "Colonne", ""), param("fill_value", "NUMBER", "Valore sostitutivo", 0)], "Scala, trasforma o completa colonne."),
    spec("data.split", "Train / test split", "Trasformazioni", [port("table", "TABLE")], [port("train", "TABLE"), port("test", "TABLE")], [
        param("test_size", "SLIDER", "Quota test", .2, min=.05, max=.5, step=.05), param("stratify_column", "COLUMN", "Stratifica", "", required=False), param("seed", "INTEGER", "Seed", 42)], "Divide il dataset in modo riproducibile."),
    spec("data.slice", "Affetta righe", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("start", "INTEGER", "Inizio", 0), param("end", "INTEGER", "Fine", 100), param("step", "INTEGER", "Passo", 1)], "Seleziona un intervallo di righe."),
    spec("data.merge_columns", "Combina tabelle", "Trasformazioni", [port("table_1", "TABLE"), port("table_2", "TABLE", required=False)], [port("table", "TABLE")],
         [param("merge_mode", "SELECT", "Modalità", "horizontal", options=["horizontal", "vertical"])], "Unisce tabelle per righe o colonne."),
    spec("data.convert_to_number", "Codifica in numeri", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE"), port("report", "METRICS", "Codifiche applicate")],
         [param("columns", "COLUMNS", "Colonne (vuoto = tutte quelle non numeriche)", ""),
          param("strategy", "SELECT", "Strategia", "auto", options=["auto", "ordinale", "one_hot", "binaria", "frequenza", "target", "etichetta", "numero"]),
          param("overrides", "CODE", "Regole per colonna (una per riga): colonna:strategia oppure colonna:ordinale:basso|medio|alto", ""),
          param("scale", "SELECT", "Scala delle codifiche ordinali", "indici", options=["indici", "0-1"]),
          param("max_onehot", "INTEGER", "Massimo di categorie per one-hot", 10),
          param("drop_first", "BOOLEAN", "One-hot senza la prima categoria", False),
          param("target_column", "COLUMN", "Colonna target (per la codifica «target»)", ""),
          param("decimal_separator", "SELECT", "Decimali (numeri scritti come testo)", "auto", options=["auto", ",", "."])],
         "Trasforma le colonne testuali in numeri scegliendo la codifica giusta per ciascuna: numeri scritti come testo, intervalli («18-25» → 21,5), sì/no → 0/1, scale ordinate "
         "(basso<medio<alto, mesi, giorni, livelli di studio, taglie, Likert…) → 0…n con minimo e massimo, date → giorni, poche categorie → one-hot, molte → frequenza o media del target. "
         "Il report spiega cosa è stato fatto a ogni colonna."),
    spec("ai.text_dataset", "Genera testi etichettati con AI", "Sorgenti", [], [port("table", "TABLE"), port("metadata", "METRICS")], [
        param("task", "SELECT", "Compito", "sentiment", options=list(TEXT_TASK_LABELS)),
        param("labels", "STRING", "Etichette (vuoto = quelle del compito)", ""),
        param("context", "CODE", "Argomento e contesto dei testi", "Recensioni della mensa scolastica scritte da studenti delle superiori"),
        param("per_label", "INTEGER", "Testi per etichetta", 15, min=2, max=100),
        param("length", "SELECT", "Lunghezza", "miste", options=["brevi", "medie", "miste"]),
        param("hard_examples", "BOOLEAN", "Includi casi difficili (ironia, negazioni, ambiguità)", True),
        param("language", "STRING", "Lingua", "italiano"),
        param("provider", "STRING", "Provider (opzionale)", ""), param("model", "STRING", "Modello (opzionale)", "")],
         "Genera un dataset sintetico di frasi con etichetta (colonne testo, etichetta), bilanciato tra le classi e senza doppioni: "
         "base per sentiment analysis, riconoscimento di emozioni, argomenti, intenti o spam. Viene salvato nella libreria dataset.", "never"),
    spec("nlp.clean_text", "Pulisci testo", "Testo", [port("table", "TABLE")], [port("table", "TABLE")], [
        param("column", "COLUMN", "Colonna", "text"), param("lowercase", "BOOLEAN", "Minuscolo", True), param("remove_numbers", "BOOLEAN", "Rimuovi numeri", False)], "Normalizza una colonna testuale."),
    spec("nlp.sentiment", "Sentiment lessicale (solo inglese)", "Testo", [port("table", "TABLE")], [port("table", "TABLE"), port("metrics", "METRICS")], [
        param("column", "COLUMN", "Colonna", "text"), param("neutral_threshold", "SLIDER", "Soglia neutra", .1, min=0, max=.5, step=.05)],
         "Calcola polarità e classe positive/negative/neutral con un dizionario di parole INGLESI (TextBlob), senza AI. "
         "Per testi in italiano usa «Analizza testi con AI» o addestra un «Classificatore di testi»."),
    spec("nlp.ai_classify", "Analizza testi con AI", "Testo", [port("table", "TABLE")], [port("table", "TABLE"), port("metrics", "METRICS")], [
        param("column", "COLUMN", "Colonna di testo", "testo"),
        param("task", "SELECT", "Compito", "sentiment", options=[*TEXT_TASK_LABELS, *TEXT_FREE_TASKS]),
        param("labels", "STRING", "Etichette ammesse (vuoto = quelle del compito)", ""),
        param("instruction", "CODE", "Istruzioni (obbligatorie per «custom»)", ""),
        param("output_column", "STRING", "Nome nuova colonna", "analisi_ai"),
        param("confidence", "BOOLEAN", "Aggiungi la sicurezza (0-1)", True),
        param("explain", "BOOLEAN", "Aggiungi una breve motivazione", False),
        param("compare_column", "COLUMN", "Confronta con etichetta vera (opzionale)", "", required=False),
        param("batch_size", "INTEGER", "Testi per chiamata", 25, min=1, max=50),
        param("provider", "STRING", "Provider (opzionale)", ""), param("model", "STRING", "Modello (opzionale)", "")],
         "Comprensione del linguaggio (NLU) con un modello AI, in qualunque lingua: sentiment, emozioni, argomento, intento, spam, tossicità, "
         "lingua, entità (persone, luoghi, organizzazioni, date) o parole chiave. Aggiunge una colonna a ogni riga; con un'etichetta vera "
         "calcola anche l'accuratezza dell'AI.", "never"),
    spec("nlp.word_frequency", "Frequenza parole", "Testo", [port("table", "TABLE")], [port("table", "TABLE"), port("metrics", "METRICS")], [
        param("column", "COLUMN", "Colonna di testo", "testo"),
        param("group_column", "COLUMN", "Separa per (es. etichetta, opzionale)", "", required=False),
        param("top", "INTEGER", "Parole da mostrare", 20, min=3, max=200),
        param("remove_stopwords", "BOOLEAN", "Ignora parole vuote (il, di, the…)", True),
        param("min_length", "INTEGER", "Lunghezza minima parola", 3, min=1, max=10)],
         "Conta le parole più frequenti (anche per etichetta): tabella parola, conteggio pronta per un grafico a barre."),
    spec("ai.transform", "Elabora con AI", "Testo", [port("input", "ANY", "Input (testo, tabella, risposta…)", required=False), port("extra", "ANY", "Contesto aggiuntivo", required=False)],
         [port("text", "ANY", "Testo"), port("table", "TABLE", "Tabella"), port("slides", "ANY", "Slide / quiz (JSON)")], [
        param("task", "SELECT", "Compito", "custom", options=list(AI_TRANSFORM_TASKS)),
        param("instruction", "CODE", "Istruzioni (obbligatorie per «custom», opzionali per gli altri)", ""),
        param("language", "STRING", "Lingua di output", "italiano"),
        param("provider", "STRING", "Provider (opzionale)", ""), param("model", "STRING", "Modello (opzionale)", ""),
        param("max_tokens", "INTEGER", "Token massimi", 2048)],
         "Elaborazione AI one-shot: ottimizza un prompt per immagini, riassumi, traduci, estrai una tabella da un testo, crea slide o un quiz live. Collega l'uscita giusta (testo, tabella, slide) al nodo successivo.", "never"),
    spec("ai.add_column", "Aggiungi colonna con AI", "Trasformazioni", [port("table", "TABLE"), port("extra", "ANY", "Analisi o contesto aggiuntivo", required=False)],
         [port("table", "TABLE"), port("metadata", "METRICS")], [
        param("name", "STRING", "Nome nuova colonna", "valutazione"),
        param("instruction", "CODE", "Criterio di valutazione per ogni riga", ""),
        param("output_type", "SELECT", "Tipo dei valori", "number", options=["number", "text", "boolean"]),
        param("min_value", "NUMBER", "Minimo numerico (vuoto = nessun limite)", "", required=False),
        param("max_value", "NUMBER", "Massimo numerico (vuoto = nessun limite)", "", required=False),
        param("batch_size", "INTEGER", "Righe per chiamata", 25, min=1, max=50),
        param("provider", "STRING", "Provider (opzionale)", ""), param("model", "STRING", "Modello (opzionale)", ""),
        param("max_tokens", "INTEGER", "Token massimi per chiamata", 2048, min=256, max=8192)],
         "Aggiunge una valutazione AI a ogni riga senza riscrivere i dati originali: restituisce l'intera tabella con la nuova colonna, verifica abbinamenti, tipi e limiti numerici, elabora tutte le righe in blocchi.", "never"),
    spec("text.from_table", "Tabella → testo", "Testo", [port("table", "TABLE")], [port("text", "ANY")], [
        param("format", "SELECT", "Formato", "markdown", options=["markdown", "csv", "json"]), param("max_rows", "INTEGER", "Righe massime", 50, min=1, max=1000)],
         "Converte una tabella in testo (Markdown, CSV o JSON) per darla a un chatbot, a un prompt o a un documento."),
    spec("text.template", "Componi testo", "Testo", [port("a", "ANY", required=False), port("b", "ANY", required=False), port("c", "ANY", required=False)], [port("text", "ANY")], [
        param("template", "CODE", "Modello ({a}, {b}, {c})", "Disegna in modo dettagliato: {a}")],
         "Costruisce un testo unendo più valori collegati (anche tabelle o risposte AI) in un modello, ad esempio per comporre un prompt."),
    spec("math.operation", "Operazione", "Matematica", [port("a", "ANY"), port("b", "ANY", required=False)], [port("result", "ANY")], [
        param("operation", "SELECT", "Operazione", "add", options=["add", "subtract", "multiply", "divide", "power", "modulo", "sqrt", "log", "sin", "cos", "round"])], "Calcolo scalare o vettoriale."),
    spec("math.result", "Risultato numerico", "Matematica", [port("value", "ANY")], [port("result", "ANY"), port("metrics", "METRICS")],
         [param("aggregation", "SELECT", "Aggregazione", "mean", options=["first", "last", "mean", "sum", "min", "max", "median", "std", "all"])], "Riduce o riassume un risultato."),
    spec("math.aggregate", "Aggrega valori", "Matematica", [port("a", "ANY"), port("b", "ANY", required=False), port("c", "ANY", required=False)], [port("result", "ANY")],
         [param("aggregation", "SELECT", "Aggregazione", "mean", options=["mean", "sum", "min", "max", "std"])], "Combina fino a tre input numerici."),
    spec("math.equation", "Equazione", "Matematica", [], [port("equation", "ANY"), port("latex", "ANY")],
         [param("expression", "CODE", "Espressione", "x**2 + 2*x + 1")], "Interpreta una formula simbolica e produce LaTeX."),
    spec("math.evaluate", "Valuta equazione", "Matematica", [port("equation", "ANY")], [port("table", "TABLE")],
         [param("x_values", "STRING", "Valori X", "-2,-1,0,1,2")], "Valuta f(x) su una lista di punti."),
    spec("math.function_analysis", "Analizza funzione", "Matematica", [port("equation", "ANY")], [port("analysis", "METRICS")], [], "Calcola derivata, integrale, zeri e punti critici."),
    spec("ml.regression", "Regressione", "Machine Learning", [port("train", "TABLE")], [port("model", "MODEL"), port("metrics", "METRICS"), port("predictions", "TABLE")], [
        param("target_column", "COLUMN", "Target", "target"), param("feature_columns", "COLUMNS", "Feature", ""), param("algorithm", "SELECT", "Algoritmo", "linear", options=["linear", "ridge", "lasso", "random_forest", "gradient_boosting", "svr", "knn"]), param("cv_folds", "INTEGER", "Cross validation", 5, min=2, max=10)], "Addestra un regressore e calcola MAE, RMSE e R²."),
    spec("ml.classification", "Classificazione", "Machine Learning", [port("train", "TABLE")], [port("model", "MODEL"), port("metrics", "METRICS"), port("predictions", "TABLE")], [
        param("target_column", "COLUMN", "Target", "target"), param("feature_columns", "COLUMNS", "Feature", ""), param("algorithm", "SELECT", "Algoritmo", "logistic", options=["logistic", "random_forest", "gradient_boosting", "svc", "knn", "naive_bayes"]), param("cv_folds", "INTEGER", "Cross validation", 5, min=2, max=10)], "Addestra un classificatore e calcola accuracy, precision, recall e F1."),
    spec("ml.text_classifier", "Classificatore di testi", "Machine Learning",
         [port("train", "TABLE", "Testi di addestramento"), port("test", "TABLE", "Testi di prova (opzionale)", required=False)],
         [port("model", "MODEL"), port("metrics", "METRICS"), port("predictions", "TABLE"), port("words", "TABLE", "Parole indicative")], [
        param("text_column", "COLUMN", "Colonna di testo", "testo"), param("target_column", "COLUMN", "Etichetta", "etichetta"),
        param("algorithm", "SELECT", "Algoritmo", "naive_bayes", options=["naive_bayes", "logistic", "linear_svm"]),
        param("features", "SELECT", "Come leggere il testo", "parole", options=["parole", "parole_e_coppie", "lettere"]),
        param("test_size", "SLIDER", "Quota di prova (senza ingresso test)", .25, min=.1, max=.5, step=.05),
        param("top_words", "INTEGER", "Parole indicative per classe", 10, min=3, max=30),
        param("seed", "INTEGER", "Seed", 42)],
         "Addestra un modello che impara a classificare testi (sentiment, argomenti, spam…) dagli esempi: TF-IDF + Naive Bayes, regressione "
         "logistica o SVM lineare. Valuta su testi mai visti (accuracy, F1, matrice di confusione) e mostra le parole che pesano di più per "
         "ogni classe. Il modello si usa poi con «Applica modello» su frasi nuove."),
    spec("ml.predict", "Applica modello", "Machine Learning", [port("model", "MODEL"), port("data", "TABLE")], [port("predictions", "TABLE")], [], "Applica un modello addestrato a nuovi dati."),
    spec("ml.forecast", "Previsione serie temporale", "Machine Learning", [port("table", "TABLE", "Serie storica")],
         [port("forecast", "TABLE", "Storico + previsione"), port("metrics", "METRICS", "Accuratezza (backtest)"), port("plot", "ANY", "Grafico")], [
        param("time_column", "COLUMN", "Colonna del tempo (vuoto = automatica)", "", required=False),
        param("value_column", "COLUMN", "Valore da prevedere (vuoto = prima numerica)", "", required=False),
        param("horizon", "INTEGER", "Periodi da prevedere", 12, min=1, max=500),
        param("method", "SELECT", "Metodo", "auto", options=["auto", "holt_winters", "linear_trend", "lag_regression", "seasonal_naive"]),
        param("season_length", "INTEGER", "Stagionalità in periodi (0 = automatica, 1 = nessuna)", 0, min=0, max=400),
        param("confidence", "SLIDER", "Intervallo di confidenza", .9, min=.5, max=.99, step=.05)],
         "Prevede i valori futuri di una serie temporale (vendite mensili, temperature, presenze…): riconosce la colonna del tempo e la stagionalità, sceglie il metodo migliore con un backtest sugli ultimi periodi e restituisce previsione, intervallo di confidenza, accuratezza e grafico."),
    spec("ml.kmeans_clustering", "Clustering K-Means", "Machine Learning", [port("table", "TABLE")], [port("table", "TABLE"), port("metrics", "METRICS"), port("plot", "ANY")], [
        param("columns", "COLUMNS", "Feature", ""), param("clusters", "INTEGER", "Cluster", 3, min=2, max=12), param("normalize", "BOOLEAN", "Normalizza", True)], "Segmenta i dati e misura silhouette e Davies-Bouldin."),
    spec("plot.2d", "Grafico", "Visualizzazioni", [port("table", "TABLE")], [port("plot", "ANY")], [param("x", "COLUMN", "Asse X", "x"), param("y", "COLUMN", "Asse Y", "y"), param("z", "COLUMN", "Asse Z (opzionale, per 3D)", "", required=False), param("color", "COLUMN", "Colore", "", required=False)], "Scatter 2D; imposta anche l'asse Z per una vista 3D orientabile."),
    spec("plot.histogram", "Istogramma", "Visualizzazioni", [port("table", "TABLE")], [port("plot", "ANY")], [param("column", "COLUMN", "Colonna", "x"), param("bins", "INTEGER", "Intervalli", 20)], "Mostra la distribuzione di una colonna."),
    spec("plot.bar", "Grafico a barre", "Visualizzazioni", [port("table", "TABLE")], [port("plot", "ANY")], [
        param("x", "COLUMN", "Categoria (es. studente)", ""), param("y", "COLUMN", "Valore numerico (es. criticita)", ""),
        param("title", "STRING", "Titolo", "Grafico a barre")],
         "Mostra un valore per ogni riga, con etichette anche testuali: una barra per studente, prodotto o categoria. Non raggruppa i valori in intervalli."),
    spec("chatbot.start", "Inizio conversazione", "Chatbot", [], [port("next", "ANY", "Avvio")],
         [param("welcome_message", "STRING", "Messaggio di benvenuto (opzionale)", "")], "Punto di ingresso del flusso: ogni chatbot deve iniziare da qui.", "never"),
    spec("chatbot.say", "Messaggio", "Chatbot", [port("trigger", "ANY", "In", required=False), port("value", "ANY", "Valore da mostrare ({valore})", required=False)], [port("next", "ANY", "Continua")], [param("message", "STRING", "Messaggio", "Ciao!")], "Invia un messaggio; richiama una variabile salvata con $nome.", "never"),
    spec("chatbot.ask", "Domanda", "Chatbot", [port("trigger", "ANY", "In", required=False)], [port("response", "ANY", "Risposta")], [param("question", "STRING", "Domanda", "Come posso aiutarti?"), param("test_response", "STRING", "Risposta test (solo anteprima)", "")], "Pone una domanda e sospende il flusso in attesa della risposta reale. Può essere il primo nodo di un dialogo.", "never"),
    spec("chatbot.if_contains", "Contiene parole", "Chatbot", [port("text", "ANY", "Testo")], [port("yes", "ANY", "Sì"), port("no", "ANY", "No")], [param("keywords", "STRING", "Parole (CSV)", "urgente"), param("case_sensitive", "BOOLEAN", "Maiuscole", False)], "Dirama il dialogo in base alle parole trovate.", "never"),
    spec("chatbot.yes_no", "Sì / No", "Chatbot", [port("text", "ANY", "Testo")], [port("yes", "ANY", "Sì"), port("no", "ANY", "No")], [], "Interpreta una risposta binaria.", "never"),
    spec("chatbot.multi_choice", "Scelta multipla", "Chatbot", [port("trigger", "ANY", "In", required=False)], [port("choice_1", "ANY"), port("choice_2", "ANY"), port("choice_3", "ANY"), port("choice_4", "ANY")], [param("question", "STRING", "Domanda", "Scegli"), *[param(f"option_{i}", "STRING", f"Opzione {i}", f"Opzione {i}") for i in range(1, 5)], param("test_choice", "INTEGER", "Scelta test (0 = nessuna, attende risposta reale)", 0, min=0, max=4)], "Sospende il flusso finché lo studente non sceglie un'opzione reale; attiva un solo ramo.", "never"),
    spec("chatbot.save_variable", "Salva variabile", "Chatbot", [port("value", "ANY")], [port("next", "ANY")], [param("variable_name", "STRING", "Nome", "risposta")], "Memorizza un valore per la sessione.", "never"),
    spec("chatbot.show_variables", "Mostra variabili", "Chatbot", [port("trigger", "ANY", "In", required=False)], [port("variables", "PARAMS")], [], "Espone lo stato della conversazione.", "never"),
    spec("llm_chatbot", "Chatbot LLM", "Chatbot", [
        port("message", "ANY", "Domanda / messaggio", required=False),
        port("context_1", "ANY", "Contesto 1", required=False),
        port("context_2", "ANY", "Contesto 2", required=False),
        port("context_3", "ANY", "Contesto 3", required=False),
    ], [port("response", "ANY", "Risposta"), port("next", "ANY", "Continua")], [
        param("system_prompt", "CODE", "Condizionamento di sistema", "Sei un assistente utile. Usa il contesto collegato (tabelle, grafici, testo di altri nodi) per rispondere in modo pertinente."),
        param("continuous", "BOOLEAN", "Iterazione continua", False),
        param("exit_phrases", "STRING", "Frasi di chiusura (esempi per il modello)", DEFAULT_EXIT_PHRASES),
        param("max_turns", "INTEGER", "Turni massimi in iterazione continua", 20, min=1, max=100),
        param("max_tokens", "INTEGER", "Token massimi", 1024)],
        "Risponde con un modello cloud; può leggere fino a 3 nodi di contesto. Con l'iterazione continua dialoga a più turni finché lo studente non chiude (es. \"grazie\", \"ok basta\").", "never"),
    spec("control.if_else", "IF / ELSE", "Controllo", [port("condition", "ANY")], [port("yes", "ANY"), port("no", "ANY")], [], "Attiva un ramo booleano.", "never"),
    spec("control.repeat_until", "Ripeti finché", "Controllo", [port("value", "ANY", "Valore da verificare")],
         [port("ok", "ANY", "Condizione ok"), port("repeat", "ANY", "Ripeti ↺"), port("exhausted", "ANY", "Tentativi finiti")], [
        param("mode", "SELECT", "Condizione", "contiene", options=list(REPEAT_MODES)),
        param("expected", "STRING", "Valore atteso / criterio", "56"),
        param("max_attempts", "INTEGER", "Tentativi massimi", 3, min=1, max=20)],
        "Se la condizione è soddisfatta prosegue da «Condizione ok», altrimenti torna a un nodo precedente da «Ripeti». Con «sempre» ripete fino al limite e prosegue da «Tentativi finiti».", "never"),
    spec("loop.for_each", "Per ogni riga", "Cicli", [port("table", "TABLE", "Tabella")],
         [port("value", "ANY", "Valore (colonna)"), port("row", "ANY", "Riga intera"), port("index", "ANY", "N° ciclo")], [
        param("column", "COLUMN", "Colonna da leggere (vuoto = prima)", "", required=False),
        param("order", "SELECT", "Ordine delle righe", "sequenziale", options=["sequenziale", "casuale"]),
        param("limit", "INTEGER", "Massimo cicli (0 = tutte le righe)", 0, min=0, max=200),
        param("on_error", "SELECT", "Se un ciclo fallisce", "ferma", options=["ferma", "salta"])],
         "Ripete i nodi collegati a valle una volta per ogni riga della tabella; il ciclo finisce quando le righe sono esaurite. Chiudilo con «Fine ciclo» per raccogliere i risultati.", "never"),
    spec("loop.collect", "Fine ciclo", "Cicli", [port("value", "ANY", "Risultato del ciclo")],
         [port("results", "ANY", "Tutti i risultati"), port("table", "TABLE", "Tabella risultati")], [],
         "Chiude un «Per ogni riga»: raccoglie il valore prodotto a ogni ciclo (testi, immagini…). I nodi collegati a valle partono quando il ciclo è finito.", "never"),
    spec("control.compare_numbers", "Confronta numeri", "Controllo", [port("a", "ANY"), port("b", "ANY")], [port("yes", "ANY"), port("no", "ANY")], [param("operator", "SELECT", "Operatore", ">", options=[">", ">=", "<", "<=", "==", "!="])], "Confronta due valori per il branching.", "never"),
    spec("control.counter", "Contatore", "Controllo", [port("trigger", "ANY", required=False)], [port("value", "ANY")], [param("start", "INTEGER", "Inizio", 0), param("step", "INTEGER", "Passo", 1)], "Incrementa un contatore di sessione.", "never"),
    spec("chatbot.end", "Fine conversazione", "Chatbot", [port("trigger", "ANY", "In", required=False)], [port("result", "ANY", "Esito")], [param("message", "STRING", "Messaggio finale", "Conversazione conclusa.")], "Chiude il ramo conversazionale: ogni percorso del flusso deve terminare qui.", "never"),
]

NODE_SPECS += [
    spec("random.values", "Valori casuali", "Sorgenti", [], [port("table", "TABLE")], [
        param("columns", "CODE", "Colonne: nome:tipo:parametri (una per riga). Tipi: int 1-100 · float 0-1 · choice a|b|c · bool · date 2024-01-01..2024-12-31 · id",
              "id:id\nvoto:int:1-10\ncolore:choice:rosso|blu|verde"),
        param("rows", "INTEGER", "Numero righe", 10, min=1, max=1000),
        param("seed", "INTEGER", "Seed (0 = ogni volta diversi)", 0, min=0)],
         "Genera una tabella di valori casuali (numeri, scelte da una lista, date, sì/no, id) secondo le colonne descritte."),
    spec("data.join", "Unisci per chiave (join)", "Trasformazioni", [port("left", "TABLE", "Tabella sinistra"), port("right", "TABLE", "Tabella destra")], [port("table", "TABLE")], [
        param("on", "STRING", "Colonna chiave (uguale in entrambe)", ""),
        param("left_on", "STRING", "Chiave sinistra (se diversa)", "", required=False), param("right_on", "STRING", "Chiave destra (se diversa)", "", required=False),
        param("how", "SELECT", "Tipo", "inner", options=["inner", "left", "right", "outer"])],
         "Come un JOIN SQL: abbina le righe di due tabelle con la stessa chiave."),
    spec("data.distinct", "Valori distinti", "Trasformazioni", [port("table", "TABLE")], [port("table", "TABLE")],
         [param("columns", "COLUMNS", "Colonne su cui decidere i duplicati (vuoto = tutte)", "")], "Elimina le righe duplicate (DISTINCT)."),
]

# Named persistent tables (executors in dataflow_tables.py). «after» only orders execution: connect the previous db node's table to it.
DB_AFTER = port("after", "ANY", "Dopo (ordine di esecuzione)", required=False)
DB_NAME = param("table_name", "STRING", "Nome della tabella", "tabella")
DB_WHERE = param("where", "CODE", "Condizione (es. punti > 5 and classe == '3A'; vuoto = tutte)", "", required=False)
NODE_SPECS += [
    spec("db.create_table", "Crea tabella", "Database", [port("table", "TABLE", "Righe iniziali", required=False), DB_AFTER], [port("table", "TABLE")], [
        DB_NAME, param("columns", "STRING", "Colonne (separate da virgola)", "nome,punti"),
        param("if_exists", "SELECT", "Se esiste già", "keep", options=["keep", "replace"])],
         "Crea una tabella con nome che resta salvata nel workflow (anche tra un'esecuzione e l'altra). «replace» la svuota e la ricrea.", "never"),
    spec("db.insert", "Inserisci righe", "Database", [port("row", "ANY", "Riga da inserire", required=False), port("table", "TABLE", "Righe da inserire", required=False), DB_AFTER],
         [port("table", "TABLE", "Tabella aggiornata"), port("count", "ANY", "Righe inserite")], [
        DB_NAME, param("values", "CODE", "Valori: colonna=valore; colonna2=valore (usa $variabile per le risposte della chat)", "")],
         "Aggiunge una o più righe alla tabella con nome (la crea se non esiste). I valori possono venire dai campi, da una riga o da una tabella collegata.", "never"),
    spec("db.read", "Leggi tabella", "Database", [DB_AFTER], [port("table", "TABLE")], [DB_NAME], "Legge tutta la tabella con nome.", "never"),
    spec("db.query", "Interroga tabella", "Database", [DB_AFTER], [port("table", "TABLE")], [
        DB_NAME, DB_WHERE, param("columns", "COLUMNS", "Colonne da mostrare (vuoto = tutte)", "", required=False),
        param("order_by", "COLUMN", "Ordina per", "", required=False), param("order", "SELECT", "Ordine", "ascending", options=["ascending", "descending"]),
        param("limit", "INTEGER", "Massimo righe (0 = tutte)", 0, min=0)],
         "SELECT sulla tabella con nome: condizione, colonne, ordinamento e limite.", "never"),
    spec("db.random_pick", "Pesca a caso", "Database", [DB_AFTER], [port("table", "TABLE", "Righe estratte"), port("row", "ANY", "Prima riga estratta")], [
        DB_NAME, DB_WHERE, param("count", "INTEGER", "Quante righe", 1, min=1, max=1000),
        param("remove", "BOOLEAN", "Rimuovi dalla tabella dopo l'estrazione", False),
        param("seed", "INTEGER", "Seed (0 = ogni volta diversa)", 0, min=0),
        param("on_empty", "SELECT", "Se non c'è nulla da estrarre", "errore", options=["errore", "ignora"])],
         "Estrae righe a caso dalla tabella con nome (opzionalmente solo quelle che rispettano la condizione, e togliendole dopo).", "never"),
    spec("db.update", "Aggiorna righe", "Database", [DB_AFTER], [port("table", "TABLE", "Tabella aggiornata"), port("count", "ANY", "Righe modificate")], [
        DB_NAME, DB_WHERE, param("set", "CODE", "Imposta: colonna=valore; colonna2=valore", "")],
         "UPDATE: cambia i valori delle righe che rispettano la condizione.", "never"),
    spec("db.delete_rows", "Elimina righe", "Database", [DB_AFTER], [port("table", "TABLE", "Tabella aggiornata"), port("count", "ANY", "Righe eliminate")], [
        DB_NAME, DB_WHERE, param("delete_all", "BOOLEAN", "Elimina tutte le righe (ignora la condizione)", False)],
         "DELETE: elimina le righe che rispettano la condizione.", "never"),
    spec("db.count", "Conta righe", "Database", [DB_AFTER], [port("count", "ANY", "Numero di righe")], [DB_NAME, DB_WHERE],
         "COUNT: quante righe ha la tabella (o quante rispettano la condizione).", "never"),
]


NODE_SPECS += [
    spec("chatbot.check_answer", "Verifica risposta", "Chatbot", [port("text", "ANY", "Risposta da verificare")], [port("yes", "ANY", "Corretta"), port("no", "ANY", "Sbagliata")], [
        param("expected", "STRING", "Risposte accettate (separate da virgola)", ""),
        param("mode", "SELECT", "Confronto", "uguale", options=["uguale", "contiene", "numero", "regex"]),
        param("tolerance", "NUMBER", "Tolleranza (solo «numero»)", 0, min=0)],
         "Verifica DETERMINISTICA di una risposta (niente AI): uguale (ignora maiuscole/accenti/spazi), contiene, numero (con tolleranza) o espressione regolare. Esce da «Corretta» o «Sbagliata»; accetta più risposte valide.", "never"),
    spec("data.parse_text", "Testo → tabella", "Trasformazioni", [port("text", "ANY", "Testo (CSV, TSV, JSON, righe)")], [port("table", "TABLE")], [
        param("format", "SELECT", "Formato", "auto", options=["auto", "csv", "tsv", "json", "righe"]),
        param("delimiter", "STRING", "Separatore (vuoto = automatico)", "", required=False),
        param("has_header", "BOOLEAN", "La prima riga è l'intestazione", True)],
         "Trasforma il testo di un file (es. letto da Files) in una tabella, SENZA AI: CSV/TSV con separatore automatico, JSON (lista di oggetti) o una riga per record.", "never"),
    spec("data.validate", "Verifica dati", "Trasformazioni", [port("table", "TABLE")],
         [port("valid", "TABLE", "Righe valide"), port("invalid", "TABLE", "Righe scartate (con motivo)"), port("report", "METRICS", "Esito"), port("ok", "ANY", "Tutto valido")], [
        param("rules", "CODE", "Regole, una per riga: colonna:regola. Regole: not_empty · number · number:0-100 · integer · in:a|b|c · regex:^[A-Z]+$ · unique · min_len:3 · max_len:20",
              "nome:not_empty\npunti:number:0-100"),
        param("on_invalid", "SELECT", "Se ci sono righe non valide", "separa", options=["separa", "errore"])],
         "Controlli algoritmici sulle righe: ogni riga che viola una regola finisce in «scartate» con il motivo. «ok» è vero solo se tutte le righe sono valide (utile per un IF). Con «errore» il nodo si ferma.", "never"),
    spec("text.extract", "Estrai con regex", "Testo", [port("text", "ANY")], [port("table", "TABLE"), port("first", "ANY", "Prima corrispondenza")], [
        param("pattern", "STRING", "Espressione regolare (i gruppi () diventano colonne)", r"\d+"),
        param("ignore_case", "BOOLEAN", "Ignora maiuscole", True)],
         "Trova nel testo tutte le corrispondenze di un'espressione regolare e le mette in tabella: estrazione esatta, senza AI.", "never"),
]

# Start/end nodes are no longer offered: a dialogue starts at its first node and ends where the path ends.
# Saved workflows that still contain them keep running, so they stay registered but hidden from the palette.
for _legacy in ("chatbot.start", "chatbot.end"):
    next(item for item in NODE_SPECS if item["id"] == _legacy)["hidden"] = True

NODE_REGISTRY = {item["id"]: item for item in NODE_SPECS}


def random_table(config: dict[str, Any]) -> dict[str, Any]:
    """Table of random values from lines ``nome:tipo:parametri`` (int 1-10, float 0-1, choice a|b|c, bool, date A..B, id)."""
    import datetime as _dt
    import random as _random

    seed = int(config.get("seed") or 0)
    rng = _random.Random(seed) if seed else _random.Random()
    count = min(1000, max(1, int(config.get("rows") or 10)))
    makers: list[tuple[str, Callable[[], Any]]] = []
    for line in re.split(r"[\n;]", str(config.get("columns") or "")):
        line = line.strip()
        if not line:
            continue
        parts = [piece.strip() for piece in line.split(":", 2)]
        name, kind, arg = parts[0], (parts[1].lower() if len(parts) > 1 else "int"), (parts[2] if len(parts) > 2 else "")
        if not name:
            raise ValueError(f"Colonna senza nome in «{line}»")
        try:
            if kind in {"int", "float"}:
                match = re.fullmatch(r"\s*(-?\d+(?:\.\d+)?)\s*(?:\.\.|-|,)\s*(-?\d+(?:\.\d+)?)\s*", arg or ("1-100" if kind == "int" else "0-1"))
                if not match:
                    raise ValueError("intervallo atteso, es. 1-10")
                low_text, high_text = match.group(1), match.group(2)
                low, high = float(low_text), float(high_text)
                if low > high:
                    low, high = high, low
                makers.append((name, (lambda lo=int(low), hi=int(high): rng.randint(lo, hi)) if kind == "int" else (lambda lo=low, hi=high: round(rng.uniform(lo, hi), 3))))
            elif kind == "choice":
                options = [item.strip() for item in re.split(r"[|,]", arg) if item.strip()]
                if not options:
                    raise ValueError
                makers.append((name, lambda options=options: rng.choice(options)))
            elif kind == "bool":
                makers.append((name, lambda: rng.random() < 0.5))
            elif kind == "date":
                start_text, _, end_text = (arg or "2024-01-01..2024-12-31").partition("..")
                start, end = _dt.date.fromisoformat(start_text.strip()), _dt.date.fromisoformat(end_text.strip())
                span = max(0, (end - start).days)
                makers.append((name, lambda start=start, span=span: (start + _dt.timedelta(days=rng.randint(0, span))).isoformat()))
            elif kind == "id":
                makers.append((name, lambda: "%08x" % rng.getrandbits(32)))
            else:
                raise ValueError(f"tipo «{kind}» sconosciuto (int, float, choice, bool, date, id)")
        except ValueError as exc:
            raise ValueError(f"Colonna «{line}» non valida" + (f": {exc}" if str(exc) else " (controlla i parametri)")) from exc
    if not makers:
        raise ValueError("Descrivi almeno una colonna, ad esempio voto:int:1-10")
    rows = [{name: make() for name, make in makers} for _ in range(count)]
    return {"columns": [name for name, _ in makers], "rows": rows, "rowCount": count}


def _norm(value: Any) -> str:
    """Case-, accent- and whitespace-insensitive form used to compare answers."""
    import unicodedata
    text = unicodedata.normalize("NFKD", value_to_text(value)).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", text).strip().lower().strip(" .!?;:,")


def check_answer(raw: Any, config: dict[str, Any]) -> dict[str, Any]:
    answer = value_to_text(raw)
    accepted = [item.strip() for item in str(config.get("expected") or "").split(",") if item.strip()]
    if not accepted:
        raise ValueError("Scrivi almeno una risposta accettata")
    mode = str(config.get("mode") or "uguale")
    if mode == "numero":
        tolerance = float(config.get("tolerance") or 0)
        try:
            found = re.search(r"-?\d+(?:[.,]\d+)?", answer)
            if not found:
                raise ValueError("nessun numero")
            number = float(found.group(0).replace(",", "."))
            good = any(abs(number - float(item.replace(",", "."))) <= tolerance + 1e-12 for item in accepted)
        except ValueError:
            good = False
    elif mode == "regex":
        try:
            good = any(re.search(item, answer, re.IGNORECASE) for item in accepted)
        except re.error as exc:
            raise ValueError(f"Espressione regolare non valida: {exc}") from exc
    elif mode == "contiene":
        good = any(_norm(item) in _norm(answer) for item in accepted)
    else:
        good = _norm(answer) in {_norm(item) for item in accepted}
    return {"yes": answer or "true" if good else None, "no": answer or "false" if not good else None}


def parse_text_table(raw: Any, config: dict[str, Any]) -> dict[str, Any]:
    import csv as _csv
    from io import StringIO
    text = value_to_text(raw).lstrip("\ufeff").strip()
    if not text:
        raise ValueError("Il testo è vuoto: non c'è nulla da trasformare in tabella")
    fmt = str(config.get("format") or "auto")
    header = bool(config.get("has_header", True))
    if fmt == "auto":
        fmt = "json" if text[:1] in "[{" else "csv"
    if fmt == "json":
        try:
            data = json.loads(text)
        except ValueError as exc:
            raise ValueError(f"JSON non valido: {exc}") from exc
        if isinstance(data, dict):
            data = data.get("rows") if isinstance(data.get("rows"), list) else [data]
        if not isinstance(data, list) or not all(isinstance(row, dict) for row in data):
            raise ValueError("Il JSON deve essere una lista di oggetti")
        return json_value(pd.DataFrame(data))
    if fmt == "righe":
        lines = [line for line in text.splitlines() if line.strip()]
        return json_value(pd.DataFrame({"riga": lines}))
    delimiter = str(config.get("delimiter") or "")
    if fmt == "tsv":
        delimiter = delimiter or "\t"
    if not delimiter:
        try:
            delimiter = _csv.Sniffer().sniff("\n".join(text.splitlines()[:20]), delimiters=",;\t|").delimiter
        except _csv.Error:
            delimiter = ","
    rows = list(_csv.reader(StringIO(text), delimiter=delimiter))
    rows = [row for row in rows if any(cell.strip() for cell in row)]
    if not rows:
        raise ValueError("Nessuna riga leggibile nel testo")
    width = max(len(row) for row in rows)
    rows = [row + [""] * (width - len(row)) for row in rows]
    names = [cell.strip() or f"colonna_{i + 1}" for i, cell in enumerate(rows[0])] if header else [f"colonna_{i + 1}" for i in range(width)]
    body = rows[1:] if header else rows
    frame = pd.DataFrame(body, columns=names)
    for name in frame.columns:  # numeric-looking columns become numbers, the rest stays text
        converted = pd.to_numeric(frame[name].str.replace(",", ".", regex=False), errors="coerce")
        if len(frame) and converted.notna().all():
            frame[name] = converted
    return json_value(frame)


def validate_table(table: Any, config: dict[str, Any]) -> dict[str, Any]:
    df = table_frame(table).reset_index(drop=True)
    rules: list[tuple[str, str, str]] = []
    for line in str(config.get("rules") or "").splitlines():
        line = line.strip()
        if not line:
            continue
        column, _, rest = line.partition(":")
        rule, _, arg = rest.partition(":")
        column, rule = column.strip(), rule.strip().lower()
        if not column or not rule:
            raise ValueError(f"Regola non valida «{line}»: usa colonna:regola")
        column = resolve_column(df.columns, column)
        if column not in df.columns:
            raise ValueError(f"La regola «{line}» usa la colonna «{column}», che non esiste. Colonne: {', '.join(available_columns(df))}")
        if rule not in {"not_empty", "number", "integer", "in", "regex", "unique", "min_len", "max_len"}:
            raise ValueError(f"Regola «{rule}» sconosciuta (not_empty, number, integer, in, regex, unique, min_len, max_len)")
        rules.append((column, rule, arg.strip()))
    if not rules:
        raise ValueError("Scrivi almeno una regola, ad esempio punti:number:0-100")
    reasons: dict[int, list[str]] = {}

    def fail(index: int, column: str, text: str) -> None:
        reasons.setdefault(index, []).append(f"{column}: {text}")

    for column, rule, arg in rules:
        series = df[column]
        if rule == "unique":
            for index in series[series.duplicated(keep=False) & series.notna()].index:
                fail(int(index), column, "valore duplicato")
            continue
        for index, value in series.items():
            index = int(index)
            empty = value is None or (isinstance(value, float) and math.isnan(value)) or str(value).strip() == ""
            if rule == "not_empty":
                if empty:
                    fail(index, column, "vuoto")
                continue
            if empty:
                fail(index, column, "vuoto")
                continue
            text = str(value).strip()
            if rule in {"number", "integer"}:
                try:
                    number = float(text.replace(",", "."))
                except ValueError:
                    fail(index, column, "non è un numero")
                    continue
                if rule == "integer" and not number.is_integer():
                    fail(index, column, "non è un intero")
                m = re.fullmatch(r"\s*(-?[\d.]+)?\s*-\s*(-?[\d.]+)?\s*", arg) if arg else None
                if m and ((m.group(1) and number < float(m.group(1))) or (m.group(2) and number > float(m.group(2)))):
                    fail(index, column, f"fuori da {arg}")
            elif rule == "in":
                if _norm(text) not in {_norm(item) for item in arg.split("|")}:
                    fail(index, column, f"non è tra {arg}")
            elif rule == "regex":
                try:
                    if not re.search(arg, text):
                        fail(index, column, f"non rispetta {arg}")
                except re.error as exc:
                    raise ValueError(f"Regola regex non valida «{arg}»: {exc}") from exc
            elif rule == "min_len" and len(text) < int(arg or 0):
                fail(index, column, f"più corto di {arg}")
            elif rule == "max_len" and len(text) > int(arg or 10**9):
                fail(index, column, f"più lungo di {arg}")
    bad = sorted(reasons)
    valid = df.drop(index=bad).reset_index(drop=True)
    invalid = df.loc[bad].copy()
    invalid["motivo"] = ["; ".join(reasons[int(i)]) for i in invalid.index]
    if bad and config.get("on_invalid") == "errore":
        first = reasons[bad[0]][0]
        raise ValueError(f"{len(bad)} righe non valide su {len(df)} (es. riga {bad[0] + 1} — {first})")
    return {"valid": json_value(valid), "invalid": json_value(invalid.reset_index(drop=True)),
            "report": {"totale": len(df), "valide": len(valid), "scartate": len(bad)},
            "ok": True if not bad else None}


def extract_matches(raw: Any, config: dict[str, Any]) -> dict[str, Any]:
    text = value_to_text(raw)
    pattern = str(config.get("pattern") or "").strip()
    if not pattern:
        raise ValueError("Scrivi l'espressione regolare da cercare")
    try:
        regex = re.compile(pattern, re.IGNORECASE if config.get("ignore_case", True) else 0)
    except re.error as exc:
        raise ValueError(f"Espressione regolare non valida: {exc}") from exc
    rows = []
    for match in regex.finditer(text):
        row: dict[str, Any] = {"corrispondenza": match.group(0)}
        row.update({f"gruppo_{i}": group for i, group in enumerate(match.groups(), start=1)})
        rows.append(row)
    columns = ["corrispondenza", *[f"gruppo_{i}" for i in range(1, regex.groups + 1)]]
    return {"table": {"columns": columns, "rows": rows, "rowCount": len(rows)}, "first": rows[0]["corrispondenza"] if rows else None}


def table_frame(value: Any) -> pd.DataFrame:
    if isinstance(value, dict) and isinstance(value.get("rows"), list):
        return pd.DataFrame(value["rows"], columns=value.get("columns"))
    if isinstance(value, list):
        return pd.DataFrame(value)
    raise ValueError("È richiesta una tabella")


def json_value(value: Any) -> Any:
    if isinstance(value, pd.DataFrame):
        clean = value.replace({np.nan: None, np.inf: None, -np.inf: None})
        return {"columns": list(clean.columns), "rows": clean.to_dict(orient="records"), "rowCount": len(clean)}
    if isinstance(value, (np.integer, np.floating, np.bool_)):
        value = value.item()
    if isinstance(value, np.ndarray):
        return value.tolist()
    if isinstance(value, dict):
        return {str(k): json_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_value(v) for v in value]
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    return value


def columns(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(item) for item in value]
    return [item.strip() for item in str(value or "").split(",") if item.strip()]


def available_columns(df: pd.DataFrame) -> list[str]:
    return [str(name) for name in df.columns]


# ── column naming ────────────────────────────────────────────────────────────
# Models and students write "month n°", "Month_N" or "mese" for the same column. Names are compared on a folded key
# (accents, case, spaces and punctuation ignored) so a harmless naming difference never fails a run.

def _fold(text: Any) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFKD", str(text)) if not unicodedata.combining(ch))


def column_key(name: Any) -> str:
    return re.sub(r"[^0-9a-z]+", "", _fold(name).lower())


def slug_column(name: Any) -> str:
    """snake_case ASCII identifier: «Month N°» → month_n, «Emissioni CO₂ (Mt)» → emissioni_co2_mt."""
    slug = re.sub(r"[^0-9a-z]+", "_", _fold(name).lower()).strip("_") or "colonna"
    if slug[0].isdigit():
        slug = f"c_{slug}"
    return slug


def slug_table(table: dict[str, Any]) -> dict[str, Any]:
    """Rename a model-generated table's columns to clean unique identifiers (rows follow)."""
    old = [str(c) for c in table.get("columns") or []]
    new: list[str] = []
    for name in old:
        candidate, n = slug_column(name), 2
        base = candidate
        while candidate in new:
            candidate, n = f"{base}_{n}", n + 1
        new.append(candidate)
    mapping = dict(zip(old, new))
    rows = [{mapping.get(str(k), slug_column(k)): v for k, v in row.items()} for row in table.get("rows") or []]
    return {**table, "columns": new, "rows": rows}


def resolve_column(available: Any, name: Any) -> str:
    """The real column that «name» refers to (exact, else same folded key when unambiguous); otherwise «name» unchanged."""
    names = [str(c) for c in available]
    text = str(name)
    if text in names:
        return text
    key = column_key(text)
    if key:
        hits = [c for c in names if column_key(c) == key]
        if len(hits) == 1:
            return hits[0]
    return text


def resolve_list(available: Any, requested: Any) -> list[str]:
    return [resolve_column(available, item) for item in columns(requested)]


_EXPR_TOKEN = re.compile(r"""`[^`]*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[^\W\d]\w*|\d+\.?\d*""")
_EXPR_WORDS = {"and", "or", "not", "in", "is", "if", "else", "True", "False", "None", "true", "false"}


def prepare_expression(df: pd.DataFrame, expression: str) -> tuple[pd.DataFrame, str]:
    """A copy of ``df`` with identifier-safe column names, and ``expression`` rewritten to use them.

    Columns can be written exactly, in backticks, or loosely (case, accents, spaces ↔ underscores).
    String literals and attribute names (``.str``) are left alone.
    """
    safe: dict[str, str] = {}
    used: set[str] = set()
    for name in df.columns:
        candidate, n = slug_column(name), 2
        if candidate in _EXPR_WORDS or keyword.iskeyword(candidate):
            candidate += "_"
        base = candidate
        while candidate in used:
            candidate, n = f"{base}_{n}", n + 1
        used.add(candidate)
        safe[str(name)] = candidate
    names = list(safe)

    def swap(match: re.Match[str]) -> str:
        token = match.group(0)
        if token[0] in "'\"" or token[0].isdigit():
            return token
        if token[0] == "`":
            return safe.get(resolve_column(names, token[1:-1]), token)
        before = match.string[:match.start()].rstrip()
        if before.endswith(".") or token in _EXPR_WORDS:
            return token
        actual = resolve_column(names, token)
        return safe[actual] if actual in safe else token

    return df.rename(columns=safe), _EXPR_TOKEN.sub(swap, expression)


def _vector(fn: Any, fallback: Any) -> Any:
    return lambda value, *rest: fn(value, *rest) if isinstance(value, (pd.Series, np.ndarray)) else fallback(value, *rest)


_SAFE_FUNCTIONS: dict[str, Any] = {
    "abs": np.abs, "round": lambda v, n=0: np.round(v, n), "sqrt": np.sqrt, "log": np.log, "log10": np.log10, "exp": np.exp,
    "sin": np.sin, "cos": np.cos, "floor": np.floor, "ceil": np.ceil, "where": np.where, "clip": np.clip,
    "min": np.minimum, "max": np.maximum,
    "int": lambda v: v.astype(int) if isinstance(v, (pd.Series, np.ndarray)) else int(v),
    "float": lambda v: v.astype(float) if isinstance(v, (pd.Series, np.ndarray)) else float(v),
    "str": lambda v: v.astype(str) if isinstance(v, pd.Series) else str(v),
    "pi": math.pi,
}
_ALLOWED_AST = (ast.Expression, ast.BinOp, ast.UnaryOp, ast.BoolOp, ast.Compare, ast.IfExp, ast.Call, ast.Name, ast.Constant,
                ast.Load, ast.Tuple, ast.List, ast.operator, ast.unaryop, ast.boolop, ast.cmpop)


class _BoolToBitwise(ast.NodeTransformer):
    """``a and b`` / ``not a`` on columns mean element-wise ``&`` / ``~``."""

    def visit_BoolOp(self, node: ast.BoolOp) -> ast.AST:
        self.generic_visit(node)
        op = ast.BitAnd() if isinstance(node.op, ast.And) else ast.BitOr()
        result = node.values[0]
        for value in node.values[1:]:
            result = ast.BinOp(left=result, op=op, right=value)
        return result

    def visit_UnaryOp(self, node: ast.UnaryOp) -> ast.AST:
        self.generic_visit(node)
        return ast.UnaryOp(op=ast.Invert(), operand=node.operand) if isinstance(node.op, ast.Not) else node


def safe_eval(df: pd.DataFrame, expression: str) -> Any:
    """Evaluate a column formula with a small whitelisted language (arithmetic, comparisons, int/float/round/sqrt/where…)."""
    tree = ast.parse(expression.strip(), mode="eval")
    for node in ast.walk(tree):
        if not isinstance(node, _ALLOWED_AST):
            raise ValueError("operazione non consentita nella formula")
        if isinstance(node, ast.Call) and not (isinstance(node.func, ast.Name) and node.func.id in _SAFE_FUNCTIONS and not node.keywords):
            raise ValueError("funzione non consentita nella formula")
    tree = ast.fix_missing_locations(_BoolToBitwise().visit(tree))
    namespace = {**_SAFE_FUNCTIONS, **{str(c): df[c] for c in df.columns}}
    return eval(compile(tree, "<formula>", "eval"), {"__builtins__": {}}, namespace)  # noqa: S307 - AST-whitelisted


def explain_expression_error(exc: Exception, df: pd.DataFrame, what: str) -> ValueError:
    message = str(exc)
    undefined = re.search(r"name '([^']+)' is not defined", message) or re.search(r"'([^']+)' is not defined", message)
    if undefined:
        word = undefined.group(1)
        return ValueError(f"{what}: «{word}» non è una colonna né una funzione nota. Colonne disponibili: {', '.join(available_columns(df))}. "
                          f"Se «{word}» è un testo, scrivilo tra virgolette (es. \"{word}\").")
    return ValueError(f"{what} non valida ({message}). Colonne disponibili: {', '.join(available_columns(df))}")


def canonical_config(node_type: str, config: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    """Map every COLUMN/COLUMNS parameter onto the real column names of the node's table input."""
    spec_ = NODE_REGISTRY.get(node_type)
    if not spec_ or not config:
        return config
    frames = []
    for key in ("table", "train", "data", "table_1"):
        value = inputs.get(key)
        if isinstance(value, dict) and isinstance(value.get("columns"), list):
            frames = [str(c) for c in value["columns"]]
            break
    if not frames:
        return config
    result = dict(config)
    for item in spec_.get("params", []):
        name, kind = item["name"], item["type"]
        if name not in result or result[name] in (None, ""):
            continue
        if kind == "COLUMN":
            result[name] = resolve_column(frames, result[name])
        elif kind == "COLUMNS":
            result[name] = ",".join(resolve_list(frames, result[name]))
    return result


def llm_rows(raw: str) -> list[dict[str, Any]]:
    """Rows from a model answer: JSON array/object (also truncated or fenced), else delimited text. Never silent garbage."""
    text = raw.strip()
    fence = re.search(r"```(?:json|csv)?\s*(.*?)```", text, re.S)
    if fence:
        text = fence.group(1).strip()
    start = min((i for i in (text.find("["), text.find("{")) if i >= 0), default=-1)
    if start >= 0:
        try:
            parsed = json.loads(text[start:])
        except ValueError:
            parsed = None
            decoder = json.JSONDecoder()
            body = text[start:]
            body = body[1:] if body.startswith("[") else body
            items: list[Any] = []
            index = 0
            while True:  # salvage every complete object of an answer cut off by the token limit
                brace = body.find("{", index)
                if brace < 0:
                    break
                try:
                    obj, index = decoder.raw_decode(body, brace)
                except ValueError:
                    break
                items.append(obj)
            parsed = items or None
        if isinstance(parsed, dict):
            parsed = next((v for v in parsed.values() if isinstance(v, list)), [parsed])
        if isinstance(parsed, list) and parsed and all(isinstance(item, dict) for item in parsed):
            return parsed
        raise ValueError("Il modello non ha restituito una tabella valida (risposta troncata o in un formato inatteso): riprova con meno righe o meno colonne")
    lines = [line for line in text.splitlines() if line.strip()]
    if len(lines) >= 2:
        delimiter = max(",;\t|", key=lines[0].count)
        if lines[0].count(delimiter) >= 1:
            rows = list(csv.DictReader(StringIO("\n".join(lines)), delimiter=delimiter))
            if rows and all(None not in row for row in rows):
                return rows
    raise ValueError("Il modello non ha restituito una tabella valida: riprova o descrivi meglio le colonne")


def require_columns(df: pd.DataFrame, requested: Any, *, fallback: list[str] | None = None,
                    label: str = "colonne") -> list[str]:
    """Resolve configured columns and return actionable errors instead of pandas traces."""
    names = resolve_list(df.columns, requested) or list(fallback or [])
    missing = [name for name in names if name not in df.columns]
    if missing:
        raise ValueError(
            f"{label.capitalize()} non presenti: {', '.join(missing)}. "
            f"Disponibili: {', '.join(available_columns(df)) or 'nessuna'}"
        )
    return names


def rename_mapping(df: pd.DataFrame, raw: Any) -> dict[str, str]:
    """Parse ``vecchio:nuovo, altro:nome`` into a pandas rename map, validating the source names."""
    mapping: dict[str, str] = {}
    for chunk in str(raw or "").split(","):
        if not chunk.strip():
            continue
        if ":" not in chunk:
            raise ValueError(f"Rinomina non valida: '{chunk.strip()}'. Usa il formato vecchio:nuovo")
        old, new = (part.strip() for part in chunk.split(":", 1))
        if old and new:
            mapping[old] = new
    require_columns(df, list(mapping), label="colonne da rinominare")
    return {resolve_column(df.columns, old): new for old, new in mapping.items()}


def numeric_values(value: Any) -> np.ndarray:
    """Coerce scalars, lists and tables (first numeric column) into a float array."""
    if isinstance(value, dict) and isinstance(value.get("rows"), list):
        df = table_frame(value).select_dtypes(include="number")
        if df.empty:
            raise ValueError("La tabella collegata non contiene colonne numeriche")
        return df.iloc[:, 0].dropna().to_numpy(dtype=float)
    if isinstance(value, dict) and "result" in value:
        value = value["result"]
    return np.asarray(value if isinstance(value, list) else [value], dtype=float)


def preferred_column(df: pd.DataFrame, requested: Any, *, numeric: bool = False,
                     exclude: set[str] | None = None, label: str = "colonna") -> str:
    excluded = exclude or set()
    candidates = [str(name) for name in (df.select_dtypes(include="number").columns if numeric else df.columns)
                  if str(name) not in excluded]
    name = resolve_column(df.columns, str(requested or "").strip())
    if name and name in df.columns and (not numeric or pd.api.types.is_numeric_dtype(df[name])) and name not in excluded:
        return name
    if candidates:
        return candidates[0]
    kind = " numeriche" if numeric else ""
    raise ValueError(f"Nessuna {label}{kind} disponibile. Colonne: {', '.join(available_columns(df)) or 'nessuna'}")


def table_to_markdown(table: dict[str, Any], max_rows: int = 50) -> str:
    rows = table.get("rows") or []
    columns = table.get("columns") or (list(rows[0].keys()) if rows else [])
    lines = ["| " + " | ".join(str(c) for c in columns) + " |", "| " + " | ".join("---" for _ in columns) + " |"]
    lines += ["| " + " | ".join(str(row.get(c, "")).replace("\n", " ") for c in columns) + " |" for row in rows[:max_rows]]
    if len(rows) > max_rows:
        lines.append(f"… e altre {len(rows) - max_rows} righe")
    return "\n".join(lines)


def value_to_text(value: Any, max_rows: int = 50) -> str:
    """Universal port coercion: any node output (LLM payload, table, plot, number, JSON) as plain text for a text input."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        if isinstance(value.get("rows"), list):
            return table_to_markdown(value, max_rows)
        if value.get("message") is not None and (value.get("provider") or value.get("model")):
            return str(value["message"])
        for key in ("text", "message", "content", "result"):
            if isinstance(value.get(key), str):
                return value[key]
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, (dict, list)):
        return json.dumps(json_value(value), ensure_ascii=False, indent=2)[:20000]
    return str(value)


WORD_PATTERN = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)?", re.UNICODE)


def text_words(text: Any, min_length: int = 1, stopwords: bool = False) -> list[str]:
    words = [word.lower().split("'")[-1].split("’")[-1] for word in WORD_PATTERN.findall(str(text or ""))]
    return [word for word in words if len(word) >= min_length and not (stopwords and word in STOPWORDS)]


def word_frequency(df: pd.DataFrame, config: dict[str, Any]) -> dict[str, Any]:
    name = preferred_column(df, config.get("column"), label="colonna testuale")
    group = str(config.get("group_column") or "").strip()
    group = resolve_column(df.columns, group) if group else ""
    if group and group not in df.columns:
        raise ValueError(f"Colonna «{config.get('group_column')}» non trovata per separare le parole")
    top = min(200, max(3, int(config.get("top", 20))))
    minimum = max(1, int(config.get("min_length", 3)))
    drop = bool(config.get("remove_stopwords", True))
    from collections import Counter
    rows: list[dict[str, Any]] = []
    groups = [(None, df)] if not group else [(key, part) for key, part in df.groupby(group, sort=True)]
    totals: dict[str, int] = {}
    for key, part in groups:
        counts = Counter(word for text in part[name] for word in text_words(text, minimum, drop))
        totals[str(key) if key is not None else "tutti"] = sum(counts.values())
        for word, count in counts.most_common(top):
            rows.append({**({group: key} if group else {}), "parola": word, "conteggio": int(count)})
    table_columns = [*([group] if group else []), "parola", "conteggio"]
    return {"table": json_value(pd.DataFrame(rows, columns=table_columns)),
            "metrics": {"testi": int(len(df)), "parole_contate": totals, "parole_distinte": len({row["parola"] for row in rows})}}


def text_classifier(inputs: dict[str, Any], config: dict[str, Any]) -> dict[str, Any]:
    """TF-IDF + a linear classifier trained on labelled texts, evaluated on texts it never saw."""
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.linear_model import LogisticRegression
    from sklearn.metrics import accuracy_score, confusion_matrix, f1_score
    from sklearn.model_selection import train_test_split
    from sklearn.naive_bayes import MultinomialNB
    from sklearn.pipeline import Pipeline
    from sklearn.svm import LinearSVC

    train = table_frame(inputs["train"])
    text = preferred_column(train, config.get("text_column"), label="colonna di testo")
    target = resolve_column(train.columns, str(config.get("target_column") or "").strip())
    if target not in train.columns:
        target = next((str(c) for c in train.columns if re.search(r"etichett|label|target|class|sentiment|categoria", str(c), re.I) and str(c) != text), "")
    if not target or target == text:
        raise ValueError("Indica la colonna con l'etichetta da imparare (es. etichetta)")
    train = train[[text, target]].dropna()
    train[text] = train[text].astype(str)
    train[target] = train[target].astype(str)
    if train[target].nunique() < 2:
        raise ValueError("Servono almeno due etichette diverse per addestrare un classificatore")
    seed = int(config.get("seed", 42))
    if inputs.get("test") is not None:
        test = table_frame(inputs["test"])
        test_text = resolve_column(test.columns, text)
        test_target = resolve_column(test.columns, target)
        if test_text not in test.columns or test_target not in test.columns:
            raise ValueError(f"I testi di prova devono avere le colonne «{text}» e «{target}»")
        test = test[[test_text, test_target]].dropna().rename(columns={test_text: text, test_target: target})
        test[text] = test[text].astype(str)
        test[target] = test[target].astype(str)
    else:
        size = min(.5, max(.1, float(config.get("test_size", .25))))
        counts = train[target].value_counts()
        stratify = train[target] if counts.min() >= 2 and len(train) * size >= len(counts) else None
        train, test = train_test_split(train, test_size=size, random_state=seed, stratify=stratify)
    if len(train) < 4 or test.empty:
        raise ValueError("Pochi testi: servono almeno una decina di esempi etichettati")
    features = str(config.get("features") or "parole")
    vectorizer = (TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4), sublinear_tf=True) if features == "lettere"
                  else TfidfVectorizer(lowercase=True, ngram_range=(1, 2) if features == "parole_e_coppie" else (1, 1),
                                       token_pattern=r"(?u)\b[^\W\d_]{2,}\b", sublinear_tf=True))
    algorithm = str(config.get("algorithm") or "naive_bayes")
    classifier = {"naive_bayes": MultinomialNB(alpha=.5), "logistic": LogisticRegression(max_iter=2000),
                  "linear_svm": LinearSVC()}.get(algorithm)
    if classifier is None:
        raise ValueError("Algoritmo non valido: usa naive_bayes, logistic o linear_svm")
    model = Pipeline([("tfidf", vectorizer), ("classifier", classifier)])
    model.fit(train[text], train[target])
    predicted = model.predict(test[text])
    classes = [str(c) for c in model.classes_]
    matrix = confusion_matrix(test[target], predicted, labels=classes)
    handle = f"model:{uuid.uuid4()}"
    MODEL_STORE[handle] = {"model": model, "features": [text], "text": True}
    out = test.copy()
    out["prediction"] = predicted
    out["corretto"] = out["prediction"] == out[target]
    if hasattr(model, "predict_proba"):
        out["sicurezza"] = np.round(model.predict_proba(test[text]).max(axis=1), 3)
    # The words that push a text towards each class (linear weights, or log-probability gap for Naive Bayes).
    names = model.named_steps["tfidf"].get_feature_names_out()
    fitted = model.named_steps["classifier"]
    if algorithm == "naive_bayes":
        logp = fitted.feature_log_prob_
        weights = np.vstack([logp[k] - np.delete(logp, k, axis=0).mean(axis=0) for k in range(len(classes))])
    else:
        coef = fitted.coef_
        weights = np.vstack([-coef[0], coef[0]]) if coef.shape[0] == 1 else coef
    top = min(30, max(3, int(config.get("top_words", 10))))
    words = [{"classe": cls, "parola": str(names[index]).strip(), "peso": round(float(weights[k][index]), 4)}
             for k, cls in enumerate(classes) for index in np.argsort(weights[k])[::-1][:top]]
    metrics = {
        "accuracy": accuracy_score(test[target], predicted),
        "f1_macro": f1_score(test[target], predicted, average="macro", zero_division=0),
        "testi_addestramento": int(len(train)), "testi_prova": int(len(test)), "classi": classes,
        "matrice_confusione": {f"vero {cls}": {f"previsto {other}": int(matrix[i][j]) for j, other in enumerate(classes)} for i, cls in enumerate(classes)},
        "per_classe": {cls: f1_score(test[target], predicted, labels=[cls], average="macro", zero_division=0) for cls in classes},
    }
    return {"model": {"handle": handle, "algorithm": algorithm, "features": [text], "target": target, "kind": "text"},
            "metrics": json_value(metrics), "predictions": json_value(out.reset_index(drop=True)),
            "words": json_value(pd.DataFrame(words, columns=["classe", "parola", "peso"]))}


async def execute_data_node(node_type: str, inputs: dict[str, Any], config: dict[str, Any], state: dict[str, Any]) -> dict[str, Any]:
    from sklearn.cluster import KMeans
    from sklearn.datasets import make_blobs, make_circles, make_classification, make_moons, make_regression
    from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor
    from sklearn.linear_model import Lasso, LinearRegression, LogisticRegression, Ridge
    from sklearn.metrics import accuracy_score, davies_bouldin_score, f1_score, mean_absolute_error, mean_squared_error, precision_score, r2_score, recall_score, silhouette_score
    from sklearn.model_selection import cross_val_score, train_test_split
    from sklearn.naive_bayes import GaussianNB
    from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor
    from sklearn.preprocessing import MinMaxScaler, RobustScaler, StandardScaler
    from sklearn.svm import SVC, SVR

    if node_type == "text.from_table":
        table = inputs.get("table") or {"columns": [], "rows": []}
        frame = table_frame(table)
        limit = max(1, int(config.get("max_rows", 50)))
        fmt = str(config.get("format") or "markdown")
        if fmt == "csv":
            return {"text": frame.head(limit).to_csv(index=False)}
        if fmt == "json":
            return {"text": json.dumps(json_value(frame.head(limit)).get("rows", []), ensure_ascii=False, indent=2)}
        return {"text": table_to_markdown(json_value(frame), limit)}
    if node_type == "text.template":
        values = {key: value_to_text(inputs.get(key)) for key in ("a", "b", "c")}
        template = str(config.get("template") or "{a}")
        return {"text": re.sub(r"\{([abc])\}", lambda m: values[m.group(1)], template)}
    if node_type == "math.numeric_input":
        return {"value": float(config.get("value", 0))}
    if node_type == "data.custom_input":
        import json
        raw = config.get("data", "[]")
        if isinstance(raw, str):
            try: data = json.loads(raw)
            except ValueError:
                from io import StringIO
                data = pd.read_csv(StringIO(raw))
        else: data = raw
        return {"table": json_value(data if isinstance(data, pd.DataFrame) else pd.DataFrame(data))}
    if node_type == "data.parse_text":
        return {"table": parse_text_table(inputs.get("text"), config)}
    if node_type == "data.validate":
        return validate_table(inputs.get("table"), config)
    if node_type == "text.extract":
        return extract_matches(inputs.get("text"), config)
    if node_type == "random.values":
        return {"table": random_table(config)}
    if node_type == "data.join":
        left, right = table_frame(inputs.get("left")), table_frame(inputs.get("right"))
        key = str(config.get("on") or "").strip()
        left_on, right_on = str(config.get("left_on") or key).strip(), str(config.get("right_on") or key).strip()
        if not left_on or not right_on:
            raise ValueError("Indica la colonna chiave del join")
        left_on, right_on = resolve_column(left.columns, left_on), resolve_column(right.columns, right_on)
        for column, frame, side in ((left_on, left, "sinistra"), (right_on, right, "destra")):
            if column not in frame.columns:
                raise ValueError(f"La colonna chiave «{column}» non esiste nella tabella {side}. Colonne: {', '.join(available_columns(frame))}")
        merged = left.merge(right, how=str(config.get("how") or "inner"), left_on=left_on, right_on=right_on, suffixes=("", "_2"))
        return {"table": json_value(merged.reset_index(drop=True))}
    if node_type == "csv.synthetic":
        kind, n, features, seed = config.get("kind", "regression"), int(config.get("samples", 100)), int(config.get("features", 3)), int(config.get("seed", 42))
        if kind == "regression": x, y = make_regression(n_samples=n, n_features=features, noise=8, random_state=seed)
        elif kind == "classification": x, y = make_classification(n_samples=n, n_features=features, n_informative=max(2, features - 1), n_redundant=0, random_state=seed)
        elif kind == "blobs": x, y = make_blobs(n_samples=n, n_features=features, random_state=seed)
        elif kind == "moons": x, y = make_moons(n_samples=n, noise=.12, random_state=seed)
        else: x, y = make_circles(n_samples=n, noise=.08, factor=.5, random_state=seed)
        df = pd.DataFrame(x, columns=[f"feature_{i+1}" for i in range(x.shape[1])]); df["target"] = y
        return {"table": json_value(df)}
    if node_type == "nlp.word_frequency":
        return word_frequency(table_frame(inputs["table"]), config)
    if node_type.startswith("data.") or node_type.startswith("nlp."):
        source = inputs.get("table") or inputs.get("table_1")
        df = table_frame(source)
        if node_type == "data.new_table":
            names = require_columns(df, config.get("columns"), fallback=list(df.columns), label="colonne da copiare")
            df = df[names].copy().rename(columns=rename_mapping(df, config.get("rename")))
            return {"table": json_value(df.reset_index(drop=True))}
        if node_type == "data.select":
            requested = columns(config.get("columns"))
            selected = require_columns(df, requested, fallback=[] if config.get("mode") == "exclude" else list(df.columns), label="colonne selezionate")
            df = df.drop(columns=selected) if config.get("mode") == "exclude" else df[selected]
        elif node_type == "data.filter":
            expression = str(config.get("expression") or "").strip()
            if expression:
                safe_df, safe_expr = prepare_expression(df, expression)
                try:
                    df = df.loc[safe_df.query(safe_expr).index]
                except Exception as first:
                    try:
                        mask = safe_eval(safe_df, safe_expr)
                        df = df.loc[mask.astype(bool)]
                    except Exception:
                        raise explain_expression_error(first, df, "Espressione di filtro") from None
        elif node_type == "data.rename_columns": df = df.rename(columns=rename_mapping(df, config.get("rename")))
        elif node_type == "data.sort":
            name = preferred_column(df, config.get("column"), label="colonna di ordinamento")
            df = df.sort_values(name, ascending=config.get("order", "ascending") != "descending", kind="stable")
            limit = int(config.get("limit") or 0)
            if limit > 0: df = df.head(limit)
        elif node_type == "data.group_by":
            group = preferred_column(df, config.get("group_column"), label="colonna di raggruppamento")
            agg = str(config.get("aggregation", "mean"))
            values = require_columns(df, config.get("value_columns"), fallback=[str(c) for c in df.select_dtypes(include="number").columns if str(c) != group], label="colonne da aggregare")
            values = [name for name in values if name != group]
            if agg == "count" or not values:
                df = df.groupby(group, dropna=False).size().reset_index(name="conteggio")
            else:
                non_numeric = [name for name in values if not pd.api.types.is_numeric_dtype(df[name])]
                if non_numeric: raise ValueError(f"Aggregazione '{agg}' richiede colonne numeriche: {', '.join(non_numeric)}")
                df = df.groupby(group, dropna=False)[values].agg(agg).reset_index()
        elif node_type == "data.compute_column":
            name = str(config.get("name") or "").strip() or "nuova_colonna"
            expression = str(config.get("expression") or "").strip()
            if not expression: raise ValueError("Scrivi una formula, ad esempio costo_euro / kwh")
            safe_df, safe_expr = prepare_expression(df, expression)
            try:
                result = safe_df.eval(safe_expr)
            except Exception as first:
                try:
                    result = safe_eval(safe_df, safe_expr)
                except Exception:
                    raise explain_expression_error(first, df, "Formula") from None
            df[name] = result
        elif node_type == "data.distinct":
            subset = [name for name in resolve_list(df.columns, config.get("columns")) if name in df.columns]
            df = df.drop_duplicates(subset=subset or None)
        elif node_type == "data.dropna": df = df.dropna(how=str(config.get("how", "any")))
        elif node_type == "data.slice": df = df.iloc[int(config.get("start", 0)):int(config.get("end", len(df))):max(1, int(config.get("step", 1)))]
        elif node_type == "data.merge_columns":
            frames = [df] + ([table_frame(inputs["table_2"])] if inputs.get("table_2") is not None else [])
            if config.get("merge_mode") != "vertical" and len(frames) == 2:
                # Side-by-side merge: suffix clashing names instead of producing duplicate keys that JSON would collapse.
                clash = set(map(str, frames[0].columns)) & set(map(str, frames[1].columns))
                frames[1] = frames[1].rename(columns={name: f"{name}_2" for name in clash})
            df = pd.concat(frames, axis=0 if config.get("merge_mode") == "vertical" else 1, ignore_index=config.get("merge_mode") == "vertical")
        elif node_type == "data.convert_to_number":
            from app.services.dataflow_encoding import encode_table
            requested = require_columns(df, config.get("columns"), fallback=[], label="colonne da codificare") if columns(config.get("columns")) else []
            df, report = encode_table(df, config, requested)
            return {"table": json_value(df.reset_index(drop=True)), "report": json_value(report)}
        elif node_type == "data.transform":
            op = config.get("operation", "standardize")
            fallback = list(df.columns) if op == "fillna" else list(df.select_dtypes(include="number").columns)
            names = require_columns(df, config.get("columns"), fallback=fallback, label="colonne da trasformare")
            if not names: raise ValueError("Non ci sono colonne compatibili da trasformare")
            if op != "fillna" and any(not pd.api.types.is_numeric_dtype(df[name]) for name in names):
                raise ValueError("Standardizzazione, normalizzazione, log e radice richiedono colonne numeriche")
            if op in {"standardize", "minmax", "robust"}: df[names] = {"standardize": StandardScaler, "minmax": MinMaxScaler, "robust": RobustScaler}[op]().fit_transform(df[names])
            elif op == "log": df[names] = np.log1p(df[names].clip(lower=0))
            elif op == "sqrt": df[names] = np.sqrt(df[names].clip(lower=0))
            else: df[names] = df[names].fillna(config.get("fill_value", 0))
        elif node_type == "data.split":
            strat = str(config.get("stratify_column") or ""); train, test = train_test_split(df, test_size=float(config.get("test_size", .2)), random_state=int(config.get("seed", 42)), stratify=df[strat] if strat in df else None)
            return {"train": json_value(train.reset_index(drop=True)), "test": json_value(test.reset_index(drop=True))}
        elif node_type == "nlp.clean_text":
            name = preferred_column(df, config.get("column"), label="colonna testuale"); series = df[name].fillna("").astype(str)
            if config.get("lowercase", True): series = series.str.lower()
            series = series.str.replace(r"[^\w\s]", " ", regex=True)
            if config.get("remove_numbers", False): series = series.str.replace(r"\d+", "", regex=True)
            df[name] = series.str.replace(r"\s+", " ", regex=True).str.strip()
        elif node_type == "nlp.sentiment":
            from textblob import TextBlob
            name = preferred_column(df, config.get("column"), label="colonna testuale"); threshold = float(config.get("neutral_threshold", .1))
            df["polarity"] = df[name].fillna("").astype(str).map(lambda text: float(TextBlob(text).sentiment.polarity))
            df["sentiment"] = df["polarity"].map(lambda value: "positive" if value > threshold else "negative" if value < -threshold else "neutral")
            distribution = {str(key): int(value) for key, value in df["sentiment"].value_counts().items()}
            return {"table": json_value(df), "metrics": {"distribution": distribution, "mean_polarity": float(df["polarity"].mean())}}
        return {"table": json_value(df.reset_index(drop=True))}
    if node_type == "math.operation":
        a, b, op = inputs.get("a", 0), inputs.get("b"), config.get("operation", "add")
        # Lists/tables become numpy arrays so "vector" maths is element-wise instead of list concatenation.
        if isinstance(a, (list, dict)): a = numeric_values(a)
        if isinstance(b, (list, dict)): b = numeric_values(b)
        if isinstance(a, np.ndarray) and op in {"sqrt", "log", "sin", "cos", "round"}:
            return {"result": json_value({"sqrt": np.sqrt, "log": np.log, "sin": np.sin, "cos": np.cos, "round": np.round}[op](a))}
        if b is None and op in {"add", "subtract"}: b = 0
        if b is None and op in {"multiply", "divide", "power", "modulo"}: b = 1
        fn = {"add": lambda: a+b, "subtract": lambda: a-b, "multiply": lambda: a*b, "divide": lambda: a/b, "power": lambda: a**b, "modulo": lambda: a%b, "sqrt": lambda: math.sqrt(a), "log": lambda: math.log(a), "sin": lambda: math.sin(a), "cos": lambda: math.cos(a), "round": lambda: round(a)}[op]
        return {"result": json_value(fn())}
    if node_type == "math.result":
        values = numeric_values(inputs.get("value")); agg = config.get("aggregation", "mean")
        if not values.size: raise ValueError("Nessun valore numerico da riassumere")
        funcs = {"first": lambda: values[0], "last": lambda: values[-1], "mean": values.mean, "sum": values.sum, "min": values.min, "max": values.max, "median": lambda: np.median(values), "std": values.std, "all": lambda: values}
        return {"result": json_value(funcs[agg]()), "metrics": {"count": int(values.size), "mean": float(values.mean()), "std": float(values.std())}}
    if node_type == "math.aggregate":
        values = np.concatenate([numeric_values(inputs[key]) for key in ("a", "b", "c") if inputs.get(key) is not None] or [np.asarray([], dtype=float)])
        if not values.size: raise ValueError("Collega almeno un valore numerico")
        agg = str(config.get("aggregation", "mean")); fn = {"mean": values.mean, "sum": values.sum, "min": values.min, "max": values.max, "std": values.std}[agg]
        return {"result": json_value(fn())}
    if node_type in {"math.equation", "math.evaluate", "math.function_analysis"}:
        import sympy as sp
        x = sp.symbols("x")
        raw = config.get("expression") if node_type == "math.equation" else inputs.get("equation")
        expression_text = raw.get("expression") if isinstance(raw, dict) else str(raw)
        expression = sp.sympify(expression_text)
        if node_type == "math.equation": return {"equation": {"expression": str(expression)}, "latex": sp.latex(expression)}
        if node_type == "math.evaluate":
            fn = sp.lambdify(x, expression, "numpy"); xs = [float(item.strip()) for item in str(config.get("x_values", "0")).split(",") if item.strip()]; return {"table": json_value(pd.DataFrame({"x": xs, "y": [float(fn(value)) for value in xs]}))}
        derivative = sp.diff(expression, x); integral = sp.integrate(expression, x)
        return {"analysis": {"expression": str(expression), "derivative": str(derivative), "integral": str(integral), "zeros": [str(item) for item in sp.solve(expression, x)], "critical_points": [str(item) for item in sp.solve(derivative, x)], "latex": sp.latex(expression)}}
    if node_type in {"ml.regression", "ml.classification"}:
        df = table_frame(inputs["train"]).dropna()
        requested_target = resolve_column(df.columns, str(config.get("target_column") or "").strip())
        target = requested_target if requested_target in df.columns else ("target" if "target" in df.columns else str(df.columns[-1]))
        feats = require_columns(df, config.get("feature_columns"), fallback=[str(c) for c in df.select_dtypes(include="number").columns if str(c) != target], label="feature")
        if target not in df.columns: raise ValueError(f"Target '{target}' non presente")
        if not feats: raise ValueError("Seleziona almeno una feature numerica")
        non_numeric = [name for name in feats if not pd.api.types.is_numeric_dtype(df[name])]
        if non_numeric: raise ValueError(f"Le feature devono essere numeriche: {', '.join(non_numeric)}")
        x, y = df[feats], df[target]; classification = node_type.endswith("classification"); algo = config.get("algorithm") or ("logistic" if classification else "linear")
        models = ({"logistic": LogisticRegression(max_iter=1000), "random_forest": RandomForestClassifier(random_state=42), "gradient_boosting": GradientBoostingClassifier(random_state=42), "svc": SVC(probability=True), "knn": KNeighborsClassifier(), "naive_bayes": GaussianNB()} if classification else {"linear": LinearRegression(), "ridge": Ridge(), "lasso": Lasso(), "random_forest": RandomForestRegressor(random_state=42), "gradient_boosting": GradientBoostingRegressor(random_state=42), "svr": SVR(), "knn": KNeighborsRegressor()})
        model = models[str(algo)]; model.fit(x, y); pred = model.predict(x); handle = f"model:{uuid.uuid4()}"; MODEL_STORE[handle] = {"model": model, "features": feats}
        if classification:
            metrics = {"accuracy": accuracy_score(y, pred), "precision": precision_score(y, pred, average="weighted", zero_division=0), "recall": recall_score(y, pred, average="weighted", zero_division=0), "f1": f1_score(y, pred, average="weighted", zero_division=0)}; scoring = "accuracy"
        else:
            metrics = {"mae": mean_absolute_error(y, pred), "rmse": math.sqrt(mean_squared_error(y, pred)), "r2": r2_score(y, pred)}; scoring = "r2"
        folds = min(int(config.get("cv_folds", 5)), len(df))
        if classification:
            folds = min(folds, int(y.value_counts().min()))
        try:
            metrics["cv_mean"] = float(cross_val_score(model, x, y, cv=folds, scoring=scoring).mean()) if folds >= 2 else None
        except ValueError:
            metrics["cv_mean"] = None
        out = df.copy(); out["prediction"] = pred
        return {"model": {"handle": handle, "algorithm": algo, "features": feats, "target": target}, "metrics": json_value(metrics), "predictions": json_value(out)}
    if node_type == "ml.text_classifier":
        return text_classifier(inputs, config)
    if node_type == "ml.predict":
        descriptor = inputs["model"]; stored = MODEL_STORE.get(descriptor.get("handle") if isinstance(descriptor, dict) else descriptor)
        if not stored: raise ValueError("Il modello non è più disponibile: riesegui il nodo di training")
        df = table_frame(inputs["data"])
        if stored.get("text"):
            # A text model reads one column: the one it was trained on, or the only text column of the new table.
            wanted = resolve_column(df.columns, stored["features"][0])
            if wanted not in df.columns:
                texts = [str(name) for name in df.columns if df[name].dtype == object]
                if len(texts) != 1:
                    raise ValueError(f"Il modello legge la colonna «{stored['features'][0]}»: la nuova tabella deve avere una colonna con questo nome")
                wanted = texts[0]
            series = df[wanted].fillna("").astype(str)
            df["prediction"] = stored["model"].predict(series)
            if hasattr(stored["model"], "predict_proba"):
                df["sicurezza"] = np.round(stored["model"].predict_proba(series).max(axis=1), 3)
            return {"predictions": json_value(df)}
        features = require_columns(df, stored["features"], label="feature richieste dal modello")
        df["prediction"] = stored["model"].predict(df[features]); return {"predictions": json_value(df)}
    if node_type == "ml.forecast":
        from app.services.dataflow_forecast import forecast_table
        return forecast_table(table_frame(inputs["table"]), config)
    if node_type == "ml.kmeans_clustering":
        df = table_frame(inputs["table"]); names = require_columns(df, config.get("columns"), fallback=[str(c) for c in df.select_dtypes(include="number").columns], label="feature")
        if not names: raise ValueError("Il clustering richiede almeno una colonna numerica")
        if any(not pd.api.types.is_numeric_dtype(df[name]) for name in names): raise ValueError("Il clustering richiede feature numeriche")
        x = df[names].dropna(); cluster_count = int(config.get("clusters", 3))
        if len(x) <= cluster_count: raise ValueError(f"Servono più di {cluster_count} righe complete per creare {cluster_count} cluster")
        values = StandardScaler().fit_transform(x) if config.get("normalize", True) else x.to_numpy(); model = KMeans(n_clusters=cluster_count, random_state=42, n_init=10).fit(values); df.loc[x.index, "cluster"] = model.labels_
        metrics = {"clusters": cluster_count, "rows": len(x), "inertia": model.inertia_, "silhouette": silhouette_score(values, model.labels_) if len(set(model.labels_)) > 1 else None, "davies_bouldin": davies_bouldin_score(values, model.labels_) if len(set(model.labels_)) > 1 else None}
        plot = None
        if len(names) >= 2:
            plot = {"kind": "scatter", "x": x[names[0]].tolist(), "y": x[names[1]].tolist(), "color": [f"Cluster {int(label)}" for label in model.labels_], "labels": {"x": names[0], "y": names[1]}, "title": f"K-Means Clustering 2D (K={cluster_count})"}
        return {"table": json_value(df), "metrics": json_value(metrics), "plot": plot}
    if node_type.startswith("plot."):
        df = table_frame(inputs["table"])
        if node_type == "plot.bar":
            require_columns(df, [config[key] for key in ("x", "y") if config.get(key)], label="colonne del grafico a barre")
            x = preferred_column(df, config.get("x"), label="categoria")
            y = str(config.get("y") or "").strip() or preferred_column(df, None, numeric=True, exclude={x}, label="valore")
            values = pd.to_numeric(df[y], errors="coerce")
            if not np.isfinite(values.to_numpy(dtype=float)).all():
                raise ValueError(f"La colonna «{y}» del grafico a barre deve contenere valori numerici finiti")
            return {"plot": {"kind": "bar", "x": df[x].astype(str).tolist(), "y": values.tolist(),
                              "labels": {"x": x, "y": y}, "title": str(config.get("title") or "Grafico a barre")}}
        if node_type == "plot.2d":
            x = preferred_column(df, config.get("x"), numeric=True, label="asse X")
            y = preferred_column(df, config.get("y"), numeric=True, exclude={x}, label="asse Y")
            color = str(config.get("color") or ""); color = color if color in df.columns else ""
            z_name = str(config.get("z") or "").strip()
            if z_name and z_name in df.columns and pd.api.types.is_numeric_dtype(df[z_name]):
                return {"plot": {"kind": "scatter3d", "x": df[x].tolist(), "y": df[y].tolist(), "z": df[z_name].tolist(),
                                  "color": df[color].tolist() if color in df else None,
                                  "labels": {"x": x, "y": y, "z": z_name}, "title": str(config.get("title") or "Grafico 3D")}}
            return {"plot": {"kind": "scatter", "x": df[x].tolist(), "y": df[y].tolist(), "color": df[color].tolist() if color in df else None, "labels": {"x": x, "y": y}, "title": str(config.get("title") or "Grafico")}}
        name = preferred_column(df, config.get("column"), numeric=True, label="colonna dell'istogramma"); counts, bins = np.histogram(df[name].dropna(), bins=int(config.get("bins", 20)))
        return {"plot": {"kind": "histogram", "x": bins[:-1].tolist(), "xEnd": bins[1:].tolist(), "y": counts.tolist(), "labels": {"x": name, "y": "conteggio"}, "title": str(config.get("title") or f"Distribuzione di {name}")}}
    if node_type in {"control.if_else", "control.compare_numbers"}:
        if node_type == "control.if_else": result = bool(inputs.get("condition"))
        else:
            a, b, op = inputs.get("a"), inputs.get("b"), config.get("operator", ">")
            result = {">": a>b, ">=": a>=b, "<": a<b, "<=": a<=b, "==": a==b, "!=": a!=b}[op]
        return {"yes": result or None, "no": (not result) or None}
    if node_type.startswith("chatbot."):
        variables = state.setdefault("variables", {})
        interpolate = lambda text: interpolate_variables(text, variables)
        if node_type == "chatbot.start": return {"next": True, "message": interpolate(config.get("welcome_message", ""))}
        if node_type == "chatbot.say":
            text = interpolate(config.get("message", ""))
            if inputs.get("value") is not None:  # a table / number / text computed by another node, shown inside the message
                shown = value_to_text(inputs["value"])
                if "{valore}" in text:
                    text = text.replace("{valore}", shown)
                elif not (shown.startswith("data:image/") and ";base64," in shown[:128]):
                    # The image-producing node already adds a preview to the conversation.
                    text = f"{text}\n\n{shown}".strip()
            return {"next": text, "message": text}
        if node_type == "chatbot.check_answer":
            return check_answer(inputs.get("text"), config)
        if node_type == "chatbot.ask": return {"response": config.get("test_response") or state.get("user_response") or "", "question": interpolate(config.get("question", ""))}
        if node_type == "chatbot.if_contains":
            text = str(inputs.get("text", "")); keys = columns(config.get("keywords")); text_cmp = text if config.get("case_sensitive") else text.lower(); found = any((k if config.get("case_sensitive") else k.lower()) in text_cmp for k in keys); return {"yes": text if found else None, "no": text if not found else None}
        if node_type == "chatbot.yes_no":
            text = str(inputs.get("text", "")).strip().lower(); yes = text in {"sì", "si", "yes", "y", "ok", "certo"}; return {"yes": text if yes else None, "no": text if not yes else None}
        if node_type == "chatbot.multi_choice":
            choice = int(config.get("test_choice") or 1); return {f"choice_{i}": config.get(f"option_{i}") if i == choice else None for i in range(1, 5)}
        if node_type == "chatbot.save_variable": variables[str(config.get("variable_name", "value"))] = inputs.get("value"); return {"next": inputs.get("value")}
        if node_type == "chatbot.show_variables": return {"variables": variables}
        if node_type == "chatbot.end": return {"result": interpolate(config.get("message", "Conversazione conclusa."))}
    if node_type == "control.counter":
        counters = state.setdefault("counters", {}); key = str(config.get("counter_id", "default")); counters[key] = counters.get(key, int(config.get("start", 0))) + int(config.get("step", 1)); return {"value": counters[key]}
    raise ValueError(f"Esecutore non disponibile per {node_type}")


_execute_data_node_raw = execute_data_node


async def execute_data_node(node_type: str, inputs: dict[str, Any], config: dict[str, Any], state: dict[str, Any]) -> dict[str, Any]:
    """Run a data node with column names resolved loosely, and plain-language errors instead of a bare ``KeyError``."""
    try:
        return await _execute_data_node_raw(node_type, inputs, canonical_config(node_type, config, inputs), state)
    except KeyError as exc:
        key = str(exc.args[0]) if exc.args else "?"
        ports = {item["name"] for item in NODE_REGISTRY.get(node_type, {}).get("inputs", [])}
        if key in ports:
            raise ValueError(f"Manca un collegamento: collega un nodo alla porta «{key}» di questo nodo") from None
        raise ValueError(f"Colonna o valore «{key}» non trovato: controlla i nomi delle colonne nella configurazione") from None
