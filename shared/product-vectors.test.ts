import { describe, expect, it } from 'vitest';
import { createDemoSnapshot } from '../server/data/demo-snapshot';
import { applyCatalogPricePositioning, compareProductsV2, estimateContentKg, inferProductVectorV2, resolveProductContentKg, vectorSimilarityV2 } from './product-vectors';
import { assessProductContent } from './product-content';

describe('vectorización de productos v2', () => {
  it('usa los maestros estructurados como evidencia de especie, etapa y formato', () => {
    const profile = inferProductVectorV2({
      name: 'Whiskas Adulto Carne 500 g',
      category: 'Alimentos Balanceados',
      subcategory: 'Small Bags',
      brand: 'Whiskas',
      line: 'Cat',
      commercialFamily: 'Legacy',
      group: 'Pet Nutrition',
      pack: 'UN',
    });
    expect(profile.vector.gatos).toBe(100);
    expect(profile.vector.adultos).toBe(96);
    expect(profile.vector.alimento_seco).toBe(100);
    expect(profile.vector.perros).toBe(0);
    expect(profile.meta.evidence.gatos).toContain('Línea: Cat');
    expect(profile.meta.confidence).toBeGreaterThanOrEqual(80);
  });

  it('no completa especie, etapa ni función cuando GESI no entrega evidencia', () => {
    const profile = inferProductVectorV2({
      name: 'Antitetánica x 2 dosis',
      category: 'Biologicos',
      subcategory: 'Vacunas grandes animales',
      brand: 'Invesbio',
    });
    expect(profile.vector.farmacia).toBe(100);
    expect(profile.vector.perros).toBe(0);
    expect(profile.vector.gatos).toBe(0);
    expect(profile.vector.adultos).toBe(0);
    expect(profile.vector.funcional).toBe(0);
  });

  it('exige términos completos y no confunde palabras que sólo contienen cat', () => {
    const profile = inferProductVectorV2({ name: 'Catéter veterinario', category: 'Instrumental' });
    expect(profile.vector.gatos).toBe(0);
    expect(profile.vector.accesorios).toBe(100);
  });

  it('penaliza incompatibilidades explícitas de especie', () => {
    const dog = inferProductVectorV2({ name: 'Alimento perro adulto', category: 'Alimentos Balanceados', line: 'Adulto' });
    const cat = inferProductVectorV2({ name: 'Alimento gato adulto', category: 'Alimentos Balanceados', line: 'Cat' });
    expect(vectorSimilarityV2(dog.vector, cat.vector)).toBeLessThan(30);
    expect(vectorSimilarityV2(dog.vector, dog.vector)).toBeCloseTo(100, 8);
  });

  it('interpreta las líneas Adulto, Puppy y Cat según el maestro real de GESI', () => {
    const adult = inferProductVectorV2({ name: 'Nutrición completa', line: 'Adulto' });
    const puppy = inferProductVectorV2({ name: 'Nutrición completa', line: 'Puppy' });
    const cat = inferProductVectorV2({ name: 'Nutrición completa', line: 'Cat' });
    expect(adult.vector.perros).toBe(100);
    expect(adult.vector.adultos).toBe(100);
    expect(puppy.vector.perros).toBe(100);
    expect(puppy.vector.cachorros).toBe(100);
    expect(cat.vector.gatos).toBe(100);
    expect(cat.vector.perros).toBe(0);
  });

  it('distingue porte pequeño, mediano y grande sin confundir el tamaño del envase', () => {
    const small = inferProductVectorV2({ name: 'Perro adulto razas pequeñas 15 kg', category: 'Alimentos Balanceados' });
    const mediumLarge = inferProductVectorV2({ name: 'Perro adulto Medium & Large 15 kg', category: 'Alimentos Balanceados' });
    const packageOnly = inferProductVectorV2({ name: 'Bolsa grande de alimento perro adulto', category: 'Alimentos Balanceados' });
    expect(small.vector.tamano_pequeno).toBe(96);
    expect(small.vector.tamano_grande).toBe(0);
    expect(mediumLarge.vector.tamano_mediano).toBe(96);
    expect(mediumLarge.vector.tamano_grande).toBe(96);
    expect(packageOnly.vector.tamano_grande).toBe(0);
  });

  it('separa necesidades funcionales y sabores explícitos de alimentos para mascotas', () => {
    const urinary = inferProductVectorV2({ name: 'Alimento gato adulto urinary salmón', category: 'Alimentos Balanceados', line: 'Cat' });
    expect(urinary.vector.salud_urinaria).toBe(96);
    expect(urinary.vector.funcional).toBeGreaterThanOrEqual(82);
    expect(urinary.vector.sabor_pescado).toBe(96);
    const human = inferProductVectorV2({ name: 'Condimento para pescado', category: 'Almacén' });
    expect(human.vector.sabor_pescado).toBe(0);
  });

  it('penaliza conflictos explícitos de edad y porte', () => {
    const puppySmall = inferProductVectorV2({ name: 'Alimento perro cachorro razas pequeñas', category: 'Alimentos Balanceados' });
    const seniorLarge = inferProductVectorV2({ name: 'Alimento perro senior razas grandes', category: 'Alimentos Balanceados' });
    expect(vectorSimilarityV2(puppySmall.vector, seniorLarge.vector)).toBeLessThan(35);
  });

  it('normaliza masas simples y deja packs y conversiones sin contrato como desconocidos', () => {
    expect(estimateContentKg('Bolsa 7,5 kg')).toBe(7.5);
    expect(estimateContentKg('Bolsa 15 + 3 kg')).toBeNull();
    expect(estimateContentKg('Bolsa 500 gr')).toBe(.5);
    expect(estimateContentKg('Caja x 12 unidades')).toBeNull();
    expect(estimateContentKg('Caja 12 x 100 g')).toBeNull();
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: 7.5, descriptions: ['Presentación ambigua'] })).toBeNull();
  });

  it.each([
    'POWER GOLD x1comp. (1MES) 20 a 40 Kg.',
    'POWER GOLD x1comp. (1MES) +40 Kg.',
    'Pipeta H-4 KG',
    'Antiparasitario hasta 10 kg',
    'Pipeta 4 ml para perros 10 kg',
    'AGUJAS DESC.25X12X100U(18G X 1)',
    'CROWN CHEWSOME GRAPE 28GR 6 UNIDADES',
    'Bin Cannister Eukanuba 15 kg con Tapa',
    'Woober Iams Gratis 1 kg',
    'Fawna MUESTRA GRATIS 400 gr.',
    'Bolsa 15 + 3 kg',
    'Caja 12 x 85 g',
    'Yerba Mate Especial LC x10 u x 500 grs',
    'Combo PetBlock 1 Tasty x80gr S/C',
    'PEDIGREE BISCROK MULTI 1 u x500gr',
    'Alimento 1 x 5 kg',
    'Pedigree 1x21KG',
    'Raza 1 X 500 GR',
    'Monedas Capitan Morgan x 500g (114u)',
    'Alimento 8 kg / 15 kg',
    'Fluralaner principio activo 500 mg',
    'Solución 500 ml',
    'Paños Premium x10 u ( 60x60) 0102G Cancat/ROSA',
    'Antipulgas 20 / 40 kg',
    'Jaula 10 kg capacidad',
    'Alimento 15 kg bolsa x 2',
    'Alimento 15 kg dos bolsas',
    'Atún 340 g (x24)',
    'Atún 340 g display 24',
    'Alimento 15 kg display',
    'Collar 40 kg perros',
  ])('no atribuye masa a contexto ambiguo: %s', (name) => {
    expect(estimateContentKg(name)).toBeNull();
  });

  it('no usa U2 como masa neta física sin un contrato de esa unidad vendible', () => {
    expect(resolveProductContentKg({
      unit1: 'UN', unit2: 'KG', unit2PerUnit1: 40,
      descriptions: ['POWER GOLD x1comp. (1MES) 20 a 40 Kg.'],
    })).toBeNull();
    expect(resolveProductContentKg({
      unit1: 'UN', unit2: 'KG', unit2PerUnit1: 7.5,
      descriptions: ['Presentación sin contenido neto informado'],
    })).toBeNull();
  });

  it('no elige entre la presentación y una relación U2/U1 que la contradice', () => {
    const contradicted = assessProductContent({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: 1.2, descriptions: ['Goma Trolli x 80g BANANAS'] });
    expect(contradicted.contentKg).toBeNull();
    expect(contradicted.evidence).toMatchObject({ status: 'contradictory', declaration: '80g' });
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'gr', unit2PerUnit1: 0.3, descriptions: ['Raza Barra de Cereal Perros Carne 30gr'] })).toBeNull();
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'gr', unit2PerUnit1: 30, descriptions: ['Raza Barra de Cereal Perros Carne 30gr'] })).toBe(.03);
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: 21, descriptions: ['Pedigree Adulto CORDERO 21 Kg (60034148)'] })).toBe(21);
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: 0.05, descriptions: ['Snickers x 49.9g ALMENDRAS'] })).toBe(.0499);
    expect(resolveProductContentKg({ unit1: 'UN', unit2: '', unit2PerUnit1: null, descriptions: ['Goma Trolli x 80g BANANAS'] })).toBe(.08);
  });

  it('reconoce abreviaturas de porte con respaldo y deja sin evidencia las ambiguas (H11)', () => {
    const base = createDemoSnapshot().products.find((product) => product.family === 'Alimentos Balanceados') ?? createDemoSnapshot().products[0];
    const vector = (name: string) => inferProductVectorV2({ ...base, name, description: '', line: 'Adulto', pack: 'UN' }).vector;
    expect(vector('PED AD RAZAS PEQ 1x21KG (60015859)').tamano_pequeno).toBeGreaterThan(0);
    const mediumLarge = vector('Old Prince Equil Adults M & L Breeds 20kg (2.11.86)');
    expect(mediumLarge.tamano_mediano).toBeGreaterThan(0);
    expect(mediumLarge.tamano_grande).toBeGreaterThan(0);
    // «Small» suelto y «RP» no alcanzan: cero significa sin evidencia, no lo contrario.
    expect(vector('Old Prince Novel Cordero y Arroz Adult Small 15 Kg (2.11.67)').tamano_pequeno).toBe(0);
    expect(vector('Old Prince PREMIUM AD RP CORDERO 15 Kg (2.11.190)').tamano_pequeno).toBe(0);
  });

  it('aplica las decisiones comerciales del 30/10 sobre packs, bonificadas, U1 y P1', () => {
    const resolve = (name: string, ratio: number | null, extra = {}) => resolveProductContentKg({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: ratio, descriptions: [name], ...extra });
    expect(resolve('Pouch Whiskas Carne 12x85gr', 1.02)).toBe(1.02);
    expect(resolve('Yerba Mate Especial LC x10 u x 500 grs', 5)).toBe(5);
    expect(resolve('Atún 340 g (x24)', 8.16)).toBe(8.16);
    expect(resolve('PEDIGREE BISCROK MULTI 1 u x500gr', .5)).toBe(.5);
    // 03/11: la conversión de GESI vale si confirma N × masa con hasta 5% de diferencia.
    expect(resolve('Pouch Cachorro 12x85gr', 1.04)).toBe(1.04);
    expect(resolve('Pouch Cachorro 12x85gr', 1.09)).toBeNull();
    // El nombre declara 10: una relación igual a una sola unidad no acredita la caja.
    expect(resolve('Yerba Mate Especial LC x10 u x 500 grs', .5)).toBeNull();
    expect(resolve('Pouch Whiskas Carne 12x85gr', null)).toBeNull();
    expect(resolve('VORAZ 22 + 3 Kg PERRO ADULTO CARNE', 25)).toBe(25);
    expect(resolve('Raza Perros Sabor Carne 20+2 Kg', 22)).toBe(22);
    expect(resolve('Raza Perros Sabor Carne 20+2 Kg', 20)).toBeNull();
    expect(resolve('Bolsa 15 + 3 kg gratis', 18)).toBeNull();
    expect(resolveProductContentKg({ unit1: 'Unidad', unit2: 'KG', unit2PerUnit1: 15, descriptions: ['Raza Perro Adulto 15 Kg'] })).toBeNull();
    expect(resolve('Goma Trolli x 80g BANANAS', 1.2, { sku: 'TRLBAN80' })).toBe(.08);
    expect(resolve('TEMP CREAMY SALMON QUESO 48G', .576, { sku: 'CREAMYSQ' })).toBe(.576);
    expect(resolve('Goma Billiken x 800g Buttons', .15, { sku: 'BILGB800B' })).toBeNull();
  });

  it('aplica las propuestas del especialista de pesos v4 (R1, R3, R4, R11)', () => {
    // R1: «+7» es edad senior, no multiplicador.
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: 15, descriptions: ['Fawna Perro Adulto Senior +7 x 15 Kg (2.37.12)'] })).toBe(15);
    expect(resolveProductContentKg({ unit1: 'UN', descriptions: ['Caja 7 x 15 Kg'] })).toBeNull();
    // R3: toda bolsa -BB es bonificada, aunque el nombre no traiga «+».
    expect(resolveProductContentKg({ unit1: 'UN', unit2: 'KG', unit2PerUnit1: 24, sku: 'ACPC210-BB', descriptions: ['Pedigree Adulto Nut.Compl Carne, Pollo & Cerales 24 kg (10255278)'] })).toBe(24);
    expect(resolveProductContentKg({ unit1: 'UN', sku: 'ACPC210-BB', descriptions: ['Pedigree Adulto Nut.Compl Carne, Pollo & Cerales 24 kg (10255278)'] })).toBeNull();
    // R4: material POP y bonificados no son unidades vendibles con contenido.
    expect(resolveProductContentKg({ unit1: 'UN', family: 'POP', descriptions: ['LATA 2 KG JUVENIA'] })).toBeNull();
    expect(resolveProductContentKg({ unit1: 'UN', family: 'Bonificados', descriptions: ['Pedigree Adulto 15 kgs'] })).toBeNull();
    expect(resolveProductContentKg({ unit1: 'UN', family: 'Promociones', descriptions: ['Alimento perro 15 kg'] })).toBeNull();
    // P4.7: el collar se vende por unidad; el conteo con masa detrás sigue siendo masa.
    expect(resolveProductContentKg({ unit1: 'UN', descriptions: ['DOMINAL COLLAR GATO X 13 GR'] })).toBeNull();
    expect(resolveProductContentKg({ unit1: 'UN', descriptions: ['Alimento perro x 15 Kg'] })).toBe(15);
    // R11: un porcentaje de composición no es dosis; un pack de sobres sigue nulo.
    expect(resolveProductContentKg({ unit1: 'UN', descriptions: ['Hersheys Chocolate 73% cacao 85 G'] })).toBe(.085);
    expect(resolveProductContentKg({ unit1: 'UN', descriptions: ['Pedigree Pouch Cachorro Carne en salsa 12x85gr (10287320)'] })).toBeNull();
  });

  it('acepta la conversión de GESI cuando confirma la masa del nombre (03/11)', () => {
    const resolve = (name: string, unit1: string, ratio: number | null) => resolveProductContentKg({ unit1, unit2: 'KG', unit2PerUnit1: ratio, descriptions: [name] });
    // U1 que no es «unidad»: vale sólo con la conversión de GESI dentro del 5%.
    expect(resolve('Gaucho Perros Adultos 1.5 Kg. Carne (7979)', '1', 1.5)).toBe(1.5);
    expect(resolve('Gaucho Perros Adultos 1.5 Kg. Carne (7979)', '1', 1.55)).toBe(1.55);
    expect(resolve('Gaucho Perros Adultos 1.5 Kg. Carne (7979)', '1', 1.7)).toBeNull();
    expect(resolve('Gaucho Perros Adultos 1.5 Kg. Carne (7979)', '1', null)).toBeNull();
    expect(resolve('Caja 12 x 85 g', 'CAJA', 1.02)).toBeNull();
    // Dosis, peso corporal y volumen siguen sin masa aunque GESI informe kilos.
    expect(resolve('POWER COMPRIMIDOS 10,1 KG / 20 KG', 'UN', 20)).toBeNull();
    expect(resolve('Vinagre de alcohol 1l MENOYO', 'UN', 1)).toBeNull();
    expect(resolve('EDULCORANTE SI-DIET 6X250', 'UN', 1.5)).toBeNull();
  });

  it('conserva masas simples explícitas y deduplica la misma declaración repetida', () => {
    expect(estimateContentKg('Alimento perro adulto 15 kg', 'Alimento perro adulto 15 kg')).toBe(15);
    expect(estimateContentKg('Talco 50 g')).toBe(.05);
    expect(estimateContentKg('TALCO ANTIPARASITARIO X 100 GRS')).toBe(.1);
    expect(estimateContentKg('Regaliz Bulldog x 75g TERROR CITRICO')).toBe(.075);
    expect(estimateContentKg('Bolsa 7,5 kg')).toBe(7.5);
  });

  it('prioriza maestros confiables y no convierte el rubro heredado Drovet en alimento', () => {
    const medicine = inferProductVectorV2({ name: 'Dexametasona iny.', category: 'Alimentos Balanceados', group: 'Drovet' });
    expect(medicine.vector.alimento_seco).toBe(0);
    expect(medicine.vector.farmacia).toBeGreaterThanOrEqual(84);
  });

  it('distingue combinaciones explícitas y respeta negaciones', () => {
    const shared = inferProductVectorV2({ name: 'Suplemento para perros y gatos de todas las edades', category: 'Alimentos suplementos y sustitutos' });
    expect(shared.vector.perros).toBeGreaterThanOrEqual(90);
    expect(shared.vector.gatos).toBeGreaterThanOrEqual(90);
    expect(shared.meta.declaredCombinations).toMatchObject({ species: 'perros y gatos', lifeStage: 'todas las edades' });
    const noChicken = inferProductVectorV2({ name: 'Alimento perro adulto sin pollo', category: 'Alimentos Balanceados' });
    expect(noChicken.vector.sabor_pollo).toBe(0);
  });

  it('asigna económico y premium por precio/kg sólo dentro de cohortes suficientes', () => {
    const seed = createDemoSnapshot().products[0];
    const cohort = Array.from({ length: 12 }, (_, index) => ({
      ...seed,
      id: `price-${index}`,
      price: (index + 4) * 1000,
      contentKg: 1,
      referencePricePerKg: (index + 4) * 1000,
      pricePosition: 'unknown' as const,
      vector: { ...seed.vector, perros: 100, gatos: 0, alimento_seco: 100, premium: 0, economico: 0 },
      vectorMeta: { ...seed.vectorMeta, evidence: {} },
    }));
    const positioned = applyCatalogPricePositioning(cohort);
    expect(positioned[0].pricePosition).toBe('budget');
    expect(positioned[0].vector.economico).toBeGreaterThanOrEqual(78);
    expect(positioned[6].pricePosition).toBe('market');
    expect(positioned[11].pricePosition).toBe('premium');
    expect(positioned[11].vector.premium).toBeGreaterThanOrEqual(78);
    expect(positioned[11].vectorMeta.evidence.premium?.[0]).toContain('Precio relativo');
    expect(positioned[0].competitorReferencePricePerKg).toBe(10_000);
    expect(positioned[0].competitorPriceSampleSize).toBe(11);
  });

  it('separa similitud, taxonomía y confianza en una comparación auditable', () => {
    const [first, second] = createDemoSnapshot().products;
    const comparison = compareProductsV2(first, second);
    expect(comparison.score).toBeGreaterThanOrEqual(0);
    expect(comparison.score).toBeLessThanOrEqual(100);
    expect(comparison.vectorScore).toBeGreaterThanOrEqual(0);
    expect(comparison.taxonomyScore).toBeGreaterThanOrEqual(0);
    expect(comparison.confidence).toBe(92);
    expect(compareProductsV2(first, first).score).toBe(100);
  });
});
