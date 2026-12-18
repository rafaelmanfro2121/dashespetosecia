import { describe, it, expect } from 'vitest';
import { htmlDeImpressao } from '@/lib/imprimirPdf';

describe('página de impressão do pedido assinado', () => {
  it('uma folha A4 sem margem por imagem, com o nome do pedido no título', () => {
    const html = htmlDeImpressao(['data:image/jpeg;base64,AAA', 'data:image/jpeg;base64,BBB'], 'Pedido_assinado_06460_João & Cia');
    expect(html).toContain('@page{size:A4 portrait;margin:0}');
    expect(html).toContain('<title>Pedido_assinado_06460_João &amp; Cia</title>');
    expect(html.match(/<img /g)).toHaveLength(2);
    expect(html).toContain('width:210mm;height:297mm');
  });

  it('o nome do cliente não quebra a página', () => {
    const html = htmlDeImpressao(['data:x'], '<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
  });
});
