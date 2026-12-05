/**
 * Nombres de grupo de artículos que Salice usa en lugar del de GESI. El grupo
 * «Provet» de GESI reúne Provet, UltraPro y Total Balance y se llama Nutrición
 * Profesional (decisión de Facundo del 05/11/2026).
 */
const PRODUCT_GROUP_ALIASES: Record<string, string> = {
  provet: 'Nutrición Profesional',
};

export function productGroupLabel(value: string) {
  return PRODUCT_GROUP_ALIASES[value.trim().toLowerCase()] ?? value;
}
