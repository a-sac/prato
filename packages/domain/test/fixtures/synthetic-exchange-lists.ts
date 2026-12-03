/** Synthetic exchange lists in the style of a dietitian plan. Not from any real plan. */
const eq = (food: string, grams: number) => ({ food, grams });

export const SYNTHETIC_GROUPS = [
  {
    id: 'g-cereals',
    name: 'Cereais',
    equivalents: [
      eq('Arroz cozido', 110),
      eq('massa cozida', 110),
      eq('PÃO DE TRIGO', 40),
      eq('Pão integral', 40),
      eq('Batata cozida', 200),
      eq('Batata-doce cozida', 150),
      eq('Flocos de aveia', 30),
      eq('Broa de milho', 45),
    ],
  },
  {
    id: 'g-protein',
    name: 'Proteína',
    equivalents: [
      eq('Peito de frango grelhado', 100),
      eq('Pescada cozida', 120),
      eq('Salmão grelhado', 90),
      eq('Ovo cozido', 110),
      eq('Atum em lata ao natural', 80),
      eq('Bacalhau cozido', 120),
      eq('Peito de peru', 100),
      eq('Carapau', 120),
    ],
  },
  {
    id: 'g-legumes',
    name: 'Leguminosas',
    equivalents: [
      eq('grão de bico cozido', 130),
      eq('Feijão preto cozido', 130),
      eq('Lentilhas cozidas', 130),
      eq('Tofu', 120),
    ],
  },
  {
    id: 'g-fruit',
    name: 'Fruta',
    equivalents: [
      eq('Maçã', 150),
      eq('Banana', 120),
      eq('Laranja', 200),
      eq('Kiwi', 150),
      eq('Morangos', 200),
    ],
  },
  {
    id: 'g-dairy',
    name: 'Lacticínios',
    equivalents: [
      eq('Iogurte natural', 125),
      eq('Queijo fresco', 60),
      eq('Leite meio-gordo', 250),
      eq('Skyr', 150),
    ],
  },
  {
    id: 'g-fat',
    name: 'Gorduras',
    equivalents: [eq('Azeite', 10), eq('Nozes', 20), eq('Amêndoas', 20), eq('Manteiga', 10)],
  },
] as const;
