---
name: Agent Task / Feature Spec
about: Strukturovane zadani ukolu pro specializovane vyvojove, QA a Review agenty
title: "[AREA] Strucny nazev ukolu"
labels: ["status:ready"]
---

<!-- U štítku area:architecture odkomentuj a vyplň povinné přiřazení: -->
<!-- **Přidělený agent:** `backend-agent` -->

## 🎯 Kontext a cíl (Context & Goal)
<!-- Proč tuto změnu děláme a čeho má dosáhnout z pohledu uživatele nebo architektury? -->

## 📂 Dotčené soubory a moduly (File Scope)
<!-- Kterých souborů se smí vývojářský agent dotknout? Ideálně 1–4 soubory, diff do ~400 řádků. -->
- `...`

## 🛠️ Technická specifikace (Technical Spec)
<!-- Konkrétní požadavky na DB schéma/migrace, API endpointy, oprávnění nebo Win98 UI komponenty -->
1. ...

## ✅ Acceptance Criteria (Pro QA Agenta)
<!-- Ověřitelný checklist ve formátu Given / When / Then -->
- [ ] Given ..., When ..., Then ...
- [ ] Všechny stávající i nové testy (`npm.cmd test`) a statická kontrola (`npm.cmd run check`) procházejí na 100 %.

## 🔗 Závislosti (Dependencies)
<!-- Např. "Depends on #..." nebo "None" -->
None
