import { describe, expect, it } from 'vitest';
import {
  MIN_RECEIVABLE_DOCUMENT_AMOUNT,
  RECEIVABLE_SELLERS,
  isActionableReceivableAmount,
  isExcludedReceivableClient,
  isReceivableSeller,
  reviewPriority,
} from './receivables-policy';

describe('política de cartera v0.10.9', () => {
  it('incluye desde $1.000 y desprecia saldos menores', () => {
    expect(MIN_RECEIVABLE_DOCUMENT_AMOUNT).toBe(1_000);
    expect(isActionableReceivableAmount(999.99)).toBe(false);
    expect(isActionableReceivableAmount(1_000)).toBe(true);
  });

  it('reconoce las razones sociales excluidas sin depender de mayúsculas o puntuación', () => {
    expect(isExcludedReceivableClient('GBA M6 SA')).toBe(true);
    expect(isExcludedReceivableClient('consumidor final')).toBe(true);
    expect(isExcludedReceivableClient('Salice Distribuciones S.A.')).toBe(true);
    expect(isExcludedReceivableClient('Veterinaria real')).toBe(false);
  });

  it('acepta únicamente los seis vendedores reales sin depender de acentos o puntuación', () => {
    expect(RECEIVABLE_SELLERS).toEqual([
      'Andres Dominguez',
      'Edgardo Larrea',
      'Ignacio Carea',
      'Ana Ottaviano',
      'Julieta Errecart',
      'Gonzalo Russian',
    ]);
    expect(isReceivableSeller('Andrés Domínguez')).toBe(true);
    expect(isReceivableSeller('gonzalo russian')).toBe(true);
    expect(isReceivableSeller('Administración')).toBe(false);
    expect(isReceivableSeller('Reventas')).toBe(false);
  });
});

describe('prioridad de revisión (H11)', () => {
  it('redondea exactamente los medios puntos de 58% riesgo + 42% oportunidad', () => {
    expect(reviewPriority(10, 85)).toBe(42);
    expect(reviewPriority(35, 10)).toBe(25);
    expect(reviewPriority(0, 0)).toBe(0);
    expect(reviewPriority(100, 100)).toBe(100);
    expect(reviewPriority(57, 30)).toBe(46);
  });
});
