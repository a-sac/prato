# Seasonal produce calendar: sources and terms

`calendar.json` says which catalog fruit and vegetables are in season in mainland Portugal, month by month. It is MIT-licensed like the rest of the repository.

## What the file is

A set of facts (month numbers per catalog id) written in Prato's own form. No table, layout or text from the sources is copied. The `phrase` field is Prato's own pt-PT wording. `months` lists only the months the source marks as fully in season; half-month marks are left out. Year-round produce (for example cebola, cenoura, limão) is not listed.

## Sources

1. Direção-Geral da Educação, Circular n.º 3/DSEEAS/DGE/2013, "Orientações sobre ementas e refeitórios escolares", Anexo 3 "Sazonalidade de frutos e hortícolas" (`dge-2013`). https://dge.mec.pt/sites/default/files/AccaoSocialEscolar/orientacoes_ementas_e_refeitorios_escolares_circular_1_agosto.pdf
2. The annex's own source (`dgs-2012`): Gregório MJ, Santos MCT, Ferreira S, Graça P. _Alimentação Inteligente – coma melhor, poupe mais_. Lisboa: Direção-Geral da Saúde, 2012, ISBN 978-972-675-197-7, "Calendário de Produção Nacional". Only facts are used. DGS summary: https://www.ssap.gov.pt/documents/20142/36323/AlimentacaoInteligente.pdf/4028388e-5550-e068-3d7d-aeb391d3d6a8

No supermarket or brand is used as a source. The rows were transcribed from source 1 and each one was re-checked against it on 2026-12-14 (see "Verification" below). Access date of the sources: 2026-12-14.

## Scope

Mainland Portugal only. The Açores and Madeira differ. Availability varies with weather and imports, so the app says "da época", never "fresco" or "mais barato".

## Catalog gaps (no catalog id yet)

nêspera, castanha, amora, beldroegas, acelga, couve lombarda, couve portuguesa, nabiças, fava fresca, ervilha fresca, brócolos crus, feijão-verde cru. Not listed because the source does not list them: nectarina, clementina, abacate, alho-francês, couve-flor, couve-galega.

## Verification

Each row was checked against source 1's Anexo 3 on 2026-12-14. "Source says" lists only the months with a full mark; split marks are left out, as above. Result: 33 pass, 3 corrected, 0 removed, 0 unverifiable.

| Row | Months in content | Source says | Result | Checked |
| --- | --- | --- | --- | --- |
| abobora | 1–5, 9–12 | 1–5, 9–12 | pass | 2026-12-14 |
| agriao | 1–4, 10–12 | 1–4, 10–12 | pass | 2026-12-14 |
| alface | 1–6, 10–12 | 1–6, 10–12 | pass | 2026-12-14 |
| alperce | 6 | 6 | pass | 2026-12-14 |
| ameixa | 6–9 | 6–9 | pass | 2026-12-14 |
| beringela | 6–10 | 6–10 | pass | 2026-12-14 |
| brocolos-cozidos | 1–6, 10–12 | 1–6, 10–12 (brócolos) | pass | 2026-12-14 |
| cereja | 6–7 | 6–7 | pass | 2026-12-14 |
| courgette | 5–10 | 5–10 (curgete) | pass | 2026-12-14 |
| couve-de-bruxelas | 1–4, 10–12 | 1–4, 10–12 | pass | 2026-12-14 |
| diospiro | 10–11 | 10–11 | pass | 2026-12-14 |
| espargos | 2–4 | 2–4 | pass | 2026-12-14 |
| espinafres | 1–5, 10–12 (was 1–5, 11–12) | 1–5, 10–12 | corrected | 2026-12-14 |
| feijao-verde-cozido | 6–9 | 6–9 (feijão verde) | pass | 2026-12-14 |
| figo | 6–9 | 6–9 | pass | 2026-12-14 |
| framboesas | 6–8 | 6–8 | pass | 2026-12-14 |
| grelos-cozidos | 1–5, 10–12 | 1–5, 10–12 (grelos) | pass | 2026-12-14 |
| kiwi | 1–3, 12 | 1–3, 12 | pass | 2026-12-14 |
| laranja | 1–5, 11–12 | 1–5, 11–12 | pass | 2026-12-14 |
| maca | 1–4, 8–12 | 1–4, 8–12 | pass | 2026-12-14 |
| melancia | 7–9 | 7–9 | pass | 2026-12-14 |
| melao | 6–9 | 6–9 (melão e meloa) | pass | 2026-12-14 |
| mirtilos | 7–8 | 7–8 | pass | 2026-12-14 |
| morango | 4–8 | 4–8 | pass | 2026-12-14 |
| nabo | 1–5, 10–12 | 1–5, 10–12 | pass | 2026-12-14 |
| pepino | 5–11 | 5–11 | pass | 2026-12-14 |
| pera | 1–3, 7–12 | 1–3, 7–12 | pass | 2026-12-14 |
| pessego | 7–9 | 7–9 | pass | 2026-12-14 |
| pimento | 6–10 | 6–10 | pass | 2026-12-14 |
| rabanete | 1–6, 10–12 | 1–6, 10–12 | pass | 2026-12-14 |
| repolho | 1–4, 10–12 | 1–4, 10–12 | pass | 2026-12-14 |
| roma | 10–11 | 10–11 | pass | 2026-12-14 |
| rucula | 1–6, 10–12 (was 1–6, 9–12) | 1–6, 10–12 | corrected | 2026-12-14 |
| tangerina | 1–4, 11–12 | 1–4, 11–12 | pass | 2026-12-14 |
| tomate | 6–10 (was 7–10) | 6–10 | corrected | 2026-12-14 |
| uva | 7–9 | 7–9 | pass | 2026-12-14 |
