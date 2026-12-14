# Seasonal produce calendar: sources and terms

`calendar.json` says which catalog fruit and vegetables are in season in mainland Portugal, month by month. It is MIT-licensed like the rest of the repository.

## What the file is

A set of facts (month numbers per catalog id) written in Prato's own form. No table, layout or text from the sources is copied. The `phrase` field is Prato's own pt-PT wording. `months` lists only the months the source marks as fully in season; half-month marks are left out. Year-round produce (for example cebola, cenoura, limão) is not listed.

## Sources

1. Direção-Geral da Educação, Circular n.º 3/DSEEAS/DGE/2013, "Orientações sobre ementas e refeitórios escolares", Anexo 3 "Sazonalidade de frutos e hortícolas" (`dge-2013`). https://dge.mec.pt/sites/default/files/AccaoSocialEscolar/orientacoes_ementas_e_refeitorios_escolares_circular_1_agosto.pdf
2. The annex's own source (`dgs-2012`): Gregório MJ, Santos MCT, Ferreira S, Graça P. _Alimentação Inteligente – coma melhor, poupe mais_. Lisboa: Direção-Geral da Saúde, 2012, ISBN 978-972-675-197-7, "Calendário de Produção Nacional". Only facts are used. DGS summary: https://www.ssap.gov.pt/documents/20142/36323/AlimentacaoInteligente.pdf/4028388e-5550-e068-3d7d-aeb391d3d6a8

No supermarket or brand is used as a source. The rows were transcribed from source 1 and are re-checked against it in the pull request that introduced them. Access date of the sources: 2026-12-14.

## Scope

Mainland Portugal only. The Açores and Madeira differ. Availability varies with weather and imports, so the app says "da época", never "fresco" or "mais barato".

## Catalog gaps (no catalog id yet)

nêspera, castanha, amora, beldroegas, acelga, couve lombarda, couve portuguesa, nabiças, fava fresca, ervilha fresca, brócolos crus, feijão-verde cru. Not listed because the source does not list them: nectarina, clementina, abacate, alho-francês, couve-flor, couve-galega.
