import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Printer, FileDown, History, ArrowLeft, Lock, Unlock, Search, Pencil, PenLine, BadgeCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { supabase } from '@/integrations/supabase/client';
import type { SupabaseClient } from '@supabase/supabase-js';
import { netRevenue } from '@/lib/payments';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from 'sonner';
import logoBlack from '@/assets/logo-black.png';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { imprimirPdf } from '@/lib/imprimirPdf';
import { assinarPdf, carregarAssinante, CORES_SELO, dataDoSelo, linhasDoSelo, PROPORCAO_SELO, type Posicao } from '@/lib/assinaturaPedido';

/** Medida do PDF (pontos) na prévia da folha: a folha A4 tem 595,28 pt de largura. */
const pt = (v: number) => `${((v / 595.28) * 100).toFixed(3)}cqw`;

interface ServiceItem {
  id: number;
  name: string;
  quantity: number;
  price: number;
}

interface CatalogProduct {
  id: string;
  name: string;
  sale_price: number;
}

interface SavedOS {
  id: string;
  os_number: string;
  cliente_nome: string;
  total: number;
  created_at: string;
}

/** Última assinatura eletrônica de cada pedido (tabela signed_documents, a mesma do admin do site). */
interface PedidoAssinado {
  service_order_id: string;
  signed_path: string;
  verification_code: string;
  created_at: string;
}


/**
 * signed_documents é tabela do site (mesmo banco) e não está nos tipos gerados
 * do sistema: acesso sem tipos, só para ela.
 */
const bancoSemTipos = supabase as unknown as SupabaseClient;

/**
 * O que aparece no PDF no lugar de um campo. O html2canvas corta o texto dos
 * campos baixos (28 px com 8 px de margem): no PDF, cada campo vira texto.
 */
function textoDoCampo(el: HTMLInputElement): string {
  const v = el.value;
  if (!v) return '';
  if (el.type === 'date') { const [a, m, d] = v.split('-'); return d && m && a ? `${d}/${m}/${a}` : v; }
  if (el.type === 'number' && el.step === '0.01') {
    const n = Number(v);
    if (!Number.isFinite(n)) return v;
    // Formato brasileiro escrito à mão (8.629,20): não depende do idioma do navegador.
    const [inteiro, centavos] = Math.abs(n).toFixed(2).split('.');
    return `${n < 0 ? '-' : ''}${inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${centavos}`;
  }
  return v;
}

/** Letra e linha dos campos no PDF (as mesmas em todos os campos). */
const FONTE_PDF = 13.5;
const LINHA_PDF = 18;
/** Até onde a letra pode diminuir para caber; mais que isso, quebra a linha. */
const FONTE_MIN_PDF = 12;
/**
 * Na foto do PDF a letra fica um pouco maior que na tela (13,5 px em vez de
 * 12), sem mudar o tamanho das caixas. Vale só durante a foto (data-foto).
 */
const CSS_LETRA_DA_FOTO = `
#os-print[data-foto] .text-xs { font-size: 13.5px !important; line-height: 18px !important; }
#os-print[data-foto] .text-sm { font-size: 15px !important; line-height: 20px !important; }
`;
/**
 * O html2canvas mede onde fica a linha de base das letras com uma imagem 1x1
 * dele, na própria página. O Tailwind põe toda imagem em `display: block`, e
 * aí a medida sai errada e todo texto do PDF desce uns 6 px (fica fora do meio
 * das caixas). Durante a foto, esta regra devolve só essa imagem ao normal.
 */
const IMAGEM_DE_MEDIDA_H2C = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const CSS_MEDIDA_H2C = `img[src="${IMAGEM_DE_MEDIDA_H2C}"]{display:inline !important;vertical-align:baseline !important}`;

/** Largura do texto com esta fonte, para saber se cabe no campo. */
function larguraDoTexto(texto: string, fonte: string): number {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return 0;
  ctx.font = fonte;
  return ctx.measureText(texto).width;
}

/**
 * A caixa de texto que entra no PDF no lugar de um campo. Copia o tamanho e as
 * bordas do campo (o número do pedido só tem a linha de baixo; a empresa
 * travada não tem borda) e põe o texto no meio da altura.
 */
function caixaDoCampo(doc: Document, o: HTMLInputElement): HTMLElement | null {
  const cs = getComputedStyle(o);
  if (cs.display === 'none' || cs.visibility === 'hidden') return null;
  if (o.type === 'checkbox' || o.type === 'radio' || o.type === 'hidden') return null;
  const multilinha = o.tagName === 'TEXTAREA';
  const texto = (multilinha ? o.value : textoDoCampo(o)) || '\u00A0';
  const caixa = doc.createElement('div');
  caixa.textContent = texto;
  const bt = parseFloat(cs.borderTopWidth) || 0;
  const bb = parseFloat(cs.borderBottomWidth) || 0;
  const bl = parseFloat(cs.borderLeftWidth) || 0;
  const br = parseFloat(cs.borderRightWidth) || 0;
  const negrito = Number(cs.fontWeight) >= 600;
  // O número do pedido (negrito) mantém o tamanho dele; o resto, todos iguais.
  let fonte = negrito ? Math.max(parseFloat(cs.fontSize) || FONTE_PDF, FONTE_PDF) : FONTE_PDF;
  const util = o.offsetWidth - bl - br - 16;
  let quebra = multilinha;
  if (!multilinha) {
    const medir = (t: number) => larguraDoTexto(texto, `${cs.fontWeight} ${t}px ${cs.fontFamily}`);
    while (fonte > FONTE_MIN_PDF && medir(fonte) > util) fonte -= 0.5;
    // Nem assim cabe: volta à letra normal e quebra a linha (a caixa cresce,
    // nada é cortado).
    quebra = medir(fonte) > util;
    if (quebra) fonte = negrito ? fonte : FONTE_PDF;
  }
  const vertical = Math.max(0, (o.offsetHeight - bt - bb - LINHA_PDF) / 2);
  Object.assign(caixa.style, {
    boxSizing: 'border-box',
    width: `${o.offsetWidth}px`,
    [quebra ? 'minHeight' : 'height']: `${o.offsetHeight}px`,
    display: 'block',
    padding: quebra
      ? '6px 8px'
      : `${vertical}px 8px`,
    borderTop: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
    borderRight: `${cs.borderRightWidth} ${cs.borderRightStyle} ${cs.borderRightColor}`,
    borderBottom: `${cs.borderBottomWidth} ${cs.borderBottomStyle} ${cs.borderBottomColor}`,
    borderLeft: `${cs.borderLeftWidth} ${cs.borderLeftStyle} ${cs.borderLeftColor}`,
    borderRadius: cs.borderRadius,
    background: 'transparent',
    color: '#000',
    fontFamily: cs.fontFamily,
    fontWeight: cs.fontWeight,
    fontSize: `${fonte}px`,
    lineHeight: `${LINHA_PDF}px`,
    textAlign: cs.textAlign === 'center' || cs.textAlign === 'right' ? cs.textAlign : 'left',
    whiteSpace: quebra ? 'pre-wrap' : 'nowrap',
    wordBreak: quebra ? 'break-word' : 'normal',
    overflow: 'hidden',
    flexShrink: '0',
  });
  return caixa;
}

/** Largura da foto do pedido, em px: a largura normal da página (max-w-4xl). */
const LARGURA_FOTO_PX = 896;

/**
 * Onde a foto do pedido entra na folha A4 (em mm). Ocupa a largura toda; se o
 * pedido for mais alto que a folha (muitos itens, observação longa), diminui
 * até caber inteiro numa folha só, centralizado, em vez de cortar o fim.
 */
function areaNaFolha(canvas: HTMLCanvasElement, folhaW: number, folhaH: number) {
  const alturaNaLargura = (canvas.height * folhaW) / canvas.width;
  const escala = Math.min(1, folhaH / alturaNaLargura);
  const w = folhaW * escala;
  return { x: (folhaW - w) / 2, y: 0, w, h: alturaNaLargura * escala };
}

const EMPRESA_STORAGE_KEY = 'os_empresa_data';

function loadEmpresaFromStorage() {
  try {
    const saved = localStorage.getItem(EMPRESA_STORAGE_KEY);
    if (saved) return JSON.parse(saved);
  } catch {}
  return { nome: 'Espetos & Cia', cnpj: '', telefone: '', endereco: '', email: '' };
}

function getNextOsNumber(orders: SavedOS[]): string {
  if (orders.length === 0) return '';
  // Find the highest numeric OS number
  let max = 0;
  orders.forEach(os => {
    const num = parseInt(os.os_number, 10);
    if (!isNaN(num) && num > max) max = num;
  });
  if (max === 0) return '';
  return String(max + 1).padStart(String(max).length >= 5 ? String(max).length : 5, '0');
}

export default function OrdemServicoPage() {
  const printRef = useRef<HTMLDivElement>(null);
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const [view, setView] = useState<'form' | 'history'>('form');
  const [savedOrders, setSavedOrders] = useState<SavedOS[]>([]);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [currentOsId, setCurrentOsId] = useState<string | null>(null);
  const [assinando, setAssinando] = useState(false);
  /** Pedido pronto para assinar: a imagem da página e onde o selo vai entrar. */
  const [escolha, setEscolha] = useState<{ original: Uint8Array; imagem: string; posicao: Posicao } | null>(null);
  const [assinados, setAssinados] = useState<Record<string, PedidoAssinado>>({});

  const [osNumber, setOsNumber] = useState('');
  const [empresa, setEmpresa] = useState(loadEmpresaFromStorage);
  const [empresaLocked, setEmpresaLocked] = useState(() => {
    // Lock by default if empresa data already saved
    return !!localStorage.getItem(EMPRESA_STORAGE_KEY);
  });
  const [cliente, setCliente] = useState({ nome: '', telefone: '', cpfCnpj: '', contato: '', email: '' });
  const [atendimento, setAtendimento] = useState({ vendedor: '', data: new Date().toISOString().split('T')[0], hora: new Date().toTimeString().slice(0, 5) });
  const [items, setItems] = useState<ServiceItem[]>([{ id: 1, name: '', quantity: 1, price: 0 }]);
  const [desconto, setDesconto] = useState(0);
  const [showDesconto, setShowDesconto] = useState(false);
  const [formaPagamento, setFormaPagamento] = useState('');
  const [descricaoPagamento, setDescricaoPagamento] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [catalogProducts, setCatalogProducts] = useState<CatalogProduct[]>([]);
  const [activeSearchId, setActiveSearchId] = useState<number | null>(null);
  const [clienteSuggestions, setClienteSuggestions] = useState<Array<{ nome: string; telefone: string; email: string; cpfCnpj: string; contato: string }>>([]);
  const [showClienteSuggestions, setShowClienteSuggestions] = useState(false);
  const subtotal = items.reduce((sum, i) => sum + i.quantity * i.price, 0);
  const total = Math.max(0, subtotal - desconto);
  const fmt = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  const fetchAssinados = useCallback(async () => {
    const { data } = await bancoSemTipos
      .from('signed_documents')
      .select('service_order_id, signed_path, verification_code, created_at')
      .not('service_order_id', 'is', null)
      .order('created_at', { ascending: false });
    const mapa: Record<string, PedidoAssinado> = {};
    // Ordenado do mais novo para o mais velho: fica a assinatura mais recente.
    (data as PedidoAssinado[] | null)?.forEach(d => { if (!mapa[d.service_order_id]) mapa[d.service_order_id] = d; });
    setAssinados(mapa);
  }, []);

  const fetchHistory = useCallback(async () => {
    const { data } = await supabase.from('service_orders').select('id, os_number, cliente_nome, total, created_at').order('created_at', { ascending: false });
    if (data) setSavedOrders(data as SavedOS[]);
    fetchAssinados();
  }, [fetchAssinados]);

  // Auto-load OS from query param (e.g., from Clientes page)
  useEffect(() => {
    const loadId = searchParams.get('load');
    if (loadId) {
      loadOS(loadId);
    }
  }, [searchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { fetchHistory(); }, [fetchHistory]);

  useEffect(() => {
    const fetchCatalog = async () => {
      const { data } = await supabase.from('products').select('id, name, sale_price').eq('is_active', true).order('name');
      if (data) setCatalogProducts(data as CatalogProduct[]);
    };
    fetchCatalog();
  }, []);

  const searchClientes = async (term: string) => {
    if (term.length < 2) { setClienteSuggestions([]); setShowClienteSuggestions(false); return; }
    const { data } = await supabase
      .from('service_orders')
      .select('cliente_nome, cliente_telefone, cliente_email, cliente_cpf_cnpj, cliente_contato')
      .ilike('cliente_nome', `%${term}%`)
      .order('created_at', { ascending: false })
      .limit(50);
    if (data) {
      const unique = new Map<string, { nome: string; telefone: string; email: string; cpfCnpj: string; contato: string }>();
      data.forEach(d => {
        if (!unique.has(d.cliente_nome)) {
          unique.set(d.cliente_nome, {
            nome: d.cliente_nome,
            telefone: d.cliente_telefone || '',
            email: d.cliente_email || '',
            cpfCnpj: d.cliente_cpf_cnpj || '',
            contato: d.cliente_contato || '',
          });
        }
      });
      setClienteSuggestions(Array.from(unique.values()));
      setShowClienteSuggestions(unique.size > 0);
    }
  };

  // Set auto OS number for new forms based on history
  useEffect(() => {
    if (!currentOsId && savedOrders.length > 0 && !osNumber) {
      const next = getNextOsNumber(savedOrders);
      if (next) setOsNumber(next);
    }
  }, [savedOrders, currentOsId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Save empresa to localStorage whenever it changes and is unlocked (being edited)
  const updateEmpresa = (update: Partial<typeof empresa>) => {
    setEmpresa(prev => {
      const updated = { ...prev, ...update };
      localStorage.setItem(EMPRESA_STORAGE_KEY, JSON.stringify(updated));
      return updated;
    });
  };

  const toggleEmpresaLock = () => {
    if (!empresaLocked) {
      // Locking: save current data
      localStorage.setItem(EMPRESA_STORAGE_KEY, JSON.stringify(empresa));
      toast.success('Dados da empresa travados');
    } else {
      toast.info('Dados da empresa liberados para edição');
    }
    setEmpresaLocked(prev => !prev);
  };

  const addItem = () => setItems(prev => [...prev, { id: Date.now(), name: '', quantity: 1, price: 0 }]);
  const removeItem = (id: number) => { if (items.length > 1) setItems(prev => prev.filter(i => i.id !== id)); };
  const updateItem = (id: number, field: keyof ServiceItem, value: string | number) => setItems(prev => prev.map(i => i.id === id ? { ...i, [field]: value } : i));

  const clearForm = useCallback((orders?: SavedOS[]) => {
    setCurrentOsId(null);
    const list = orders || savedOrders;
    const next = getNextOsNumber(list);
    setOsNumber(next);
    setCliente({ nome: '', telefone: '', cpfCnpj: '', contato: '', email: '' });
    setAtendimento({ vendedor: '', data: new Date().toISOString().split('T')[0], hora: new Date().toTimeString().slice(0, 5) });
    setItems([{ id: 1, name: '', quantity: 1, price: 0 }]);
    setDesconto(0);
    setShowDesconto(false);
    setFormaPagamento('');
    setDescricaoPagamento('');
    setObservacoes('');
    setEmpresa(loadEmpresaFromStorage());
  }, [savedOrders]);

  /**
   * Salva o pedido no sistema (o que o antigo botão Salvar fazia): grava ou
   * atualiza o pedido, acerta o valor no financeiro e cadastra produtos novos.
   * Devolve o id do pedido e a lista atualizada, ou null se não salvou.
   * `limpar`: já abre um pedido novo em branco. `avisar`: mostra o aviso de salvo.
   */
  const salvarPedido = async ({ limpar = true, avisar = true } = {}): Promise<{ id: string; pedidos?: SavedOS[] } | null> => {
    if (!user) { toast.error('Faça login primeiro'); return null; }
    if (!cliente.nome) { toast.error('Preencha o nome do cliente'); return null; }
    let idPedido = currentOsId;

    const payload = {
      os_number: osNumber,
      empresa_nome: empresa.nome, empresa_cnpj: empresa.cnpj, empresa_telefone: empresa.telefone, empresa_endereco: empresa.endereco, empresa_email: empresa.email,
      cliente_nome: cliente.nome, cliente_telefone: cliente.telefone, cliente_cpf_cnpj: cliente.cpfCnpj, cliente_contato: cliente.contato, cliente_email: cliente.email,
      vendedor: atendimento.vendedor, atendimento_data: atendimento.data, atendimento_hora: atendimento.hora,
      items: items as any, subtotal, desconto, total,
      forma_pagamento: formaPagamento, descricao_pagamento: descricaoPagamento, observacoes,
      user_id: user.id,
    };

    if (currentOsId) {
      const { error } = await supabase.from('service_orders').update(payload).eq('id', currentOsId);
      if (error) { toast.error('Erro ao atualizar o pedido'); return null; }
      if (avisar) toast.success('Pedido atualizado');

      // Sync transaction amount if one exists for this OS
      try {
        const { data: existingTx } = await supabase
          .from('transactions')
          .select('id, payment_method')
          .ilike('description', `%OS #${osNumber}%`)
          .eq('type', 'entrada')
          .limit(1)
          .maybeSingle();
        if (existingTx) {
          // Recalcula o líquido com o novo total: taxa só sobre as parcelas pagas no cartão.
          const { data: paidInfo } = await supabase
            .from('service_orders')
            .select('*')
            .eq('id', currentOsId)
            .maybeSingle();
          const txAmount = netRevenue({
            total,
            paid_amount: paidInfo?.paid_amount ?? 0,
            payment_method_client: paidInfo?.payment_method_client ?? existingTx.payment_method,
            payments: paidInfo?.payments,
          });
          await supabase.from('transactions').update({ amount: txAmount }).eq('id', existingTx.id);
        }
      } catch (err) {
        console.error('[OS] Erro ao sincronizar transação:', err);
      }
    } else {
      const { data: novo, error } = await supabase.from('service_orders').insert(payload).select('id').single();
      if (error || !novo) { toast.error('Erro ao salvar o pedido'); return null; }
      idPedido = novo.id;
      if (avisar) toast.success('Pedido salvo');
    }

    // Auto-register new products from OS items
    try {
      const { data: existingProducts } = await supabase.from('products').select('name');
      const existingNames = (existingProducts || []).map((p: any) => p.name.toUpperCase());
      
      const newProducts: { name: string; sale_price: number }[] = [];
      items.forEach(item => {
        if (!item.name || !item.name.trim()) return;
        const itemNameUpper = item.name.trim().toUpperCase();
        // Check if already exists (exact or partial match)
        const exists = existingNames.some((eName: string) => 
          eName === itemNameUpper || 
          itemNameUpper.includes(eName) || 
          eName.includes(itemNameUpper)
        );
        if (!exists) {
          // Avoid duplicates within the same batch
          const alreadyInBatch = newProducts.some(np => np.name.toUpperCase() === itemNameUpper);
          if (!alreadyInBatch) {
            newProducts.push({ name: item.name.trim(), sale_price: item.price || 0 });
          }
        }
      });

      if (newProducts.length > 0) {
        const inserts = newProducts.map(p => ({
          name: p.name,
          sale_price: p.sale_price,
          material_cost: 0,
          labor_cost: 0,
          other_costs: 0,
        }));
        await supabase.from('products').insert(inserts);
        toast.info(`📦 ${newProducts.length} novo(s) produto(s) cadastrado(s) automaticamente`);
      }
    } catch (err) {
      console.error('[OS] Erro ao auto-cadastrar produtos:', err);
    }

    const { data: freshOrders } = await supabase.from('service_orders').select('id, os_number, cliente_nome, total, created_at').order('created_at', { ascending: false });
    if (freshOrders) setSavedOrders(freshOrders as SavedOS[]);
    if (limpar) clearForm(freshOrders as SavedOS[] | undefined);
    return idPedido ? { id: idPedido, pedidos: (freshOrders as SavedOS[] | null) ?? undefined } : null;
  };

  const loadOS = async (id: string) => {
    const { data } = await supabase.from('service_orders').select('*').eq('id', id).single();
    if (!data) return;
    setCurrentOsId(data.id);
    setOsNumber(data.os_number || '');
    // Load empresa data from DB if available (for PDF accuracy), otherwise keep localStorage
    if (data.empresa_nome) {
      const loadedEmpresa = {
        nome: data.empresa_nome || '',
        cnpj: data.empresa_cnpj || '',
        telefone: data.empresa_telefone || '',
        endereco: data.empresa_endereco || '',
        email: data.empresa_email || '',
      };
      setEmpresa(loadedEmpresa);
    }
    setCliente({ nome: data.cliente_nome || '', telefone: data.cliente_telefone || '', cpfCnpj: data.cliente_cpf_cnpj || '', contato: data.cliente_contato || '', email: (data as any).cliente_email || '' });
    setAtendimento({ vendedor: data.vendedor || '', data: data.atendimento_data || '', hora: data.atendimento_hora || '' });
    setItems((data.items as any as ServiceItem[]) || [{ id: 1, name: '', quantity: 1, price: 0 }]);
    setDesconto(Number(data.desconto) || 0);
    setShowDesconto(Number(data.desconto) > 0);
    setFormaPagamento(data.forma_pagamento || '');
    setDescricaoPagamento(data.descricao_pagamento || '');
    setObservacoes(data.observacoes || '');
    setView('form');
  };

  const deleteOS = async (id: string) => {
    await supabase.from('service_orders').delete().eq('id', id);
    toast.success('OS removida');
    fetchHistory();
  };

  const expandTextareas = useCallback(() => {
    if (!printRef.current) return;
    const textareas = printRef.current.querySelectorAll('textarea');

    textareas.forEach((ta) => {
      const textarea = ta as HTMLTextAreaElement;
      textarea.style.height = 'auto';
      textarea.style.overflow = 'hidden';
      textarea.style.height = `${textarea.scrollHeight}px`;
      textarea.style.overflow = 'visible';
    });
  }, []);

  useEffect(() => {
    const handleBeforePrint = () => expandTextareas();
    window.addEventListener('beforeprint', handleBeforePrint);
    return () => window.removeEventListener('beforeprint', handleBeforePrint);
  }, [expandTextareas]);

  /**
   * Fotografa o pedido do jeito que ele sai no PDF. Com `espacoAssinatura`, abre
   * espaço acima da linha "Responsável pelo atendimento" para o selo da
   * assinatura e devolve onde essa linha ficou, em frações da imagem.
   */
  const capturarPedido = async (espacoAssinatura = false) => {
    const root = printRef.current!;
    // A foto sai sempre na mesma largura (a largura normal do pedido), seja qual
    // for a tela: numa tela menor tudo quebrava em mais linhas e o pedido
    // passava do tamanho da folha.
    const larguraAntes = root.style.width;
    const maximaAntes = root.style.maxWidth;
    root.style.width = `${LARGURA_FOTO_PX}px`;
    root.style.maxWidth = 'none';
    const letra = document.createElement('style');
    letra.textContent = CSS_LETRA_DA_FOTO;
    document.head.appendChild(letra);
    root.dataset.foto = '1';
    expandTextareas();
    // Botões e o que não vai no papel
    const noPrintEls = root.querySelectorAll('.no-print');
    noPrintEls.forEach(el => (el as HTMLElement).style.display = 'none');

    const assinaturas = root.querySelector('.print-signatures') as HTMLElement | null;
    if (espacoAssinatura && assinaturas) {
      // Espaço para o selo acima da linha. Se o pedido for mais alto que a folha,
      // ele vai diminuir para caber, e o espaço diminui junto: então já abre
      // mais espaço, na mesma proporção, para o selo não cobrir o "Autorizo".
      assinaturas.style.marginTop = '0px';
      const folhaPx = (LARGURA_FOTO_PX * 297) / 210;
      const precisa = alturaSeloNaPagina() * folhaPx + 14;
      const altura = root.offsetHeight;
      const espaco = altura + 130 <= folhaPx ? 130 : Math.ceil((precisa * altura) / (folhaPx - precisa));
      assinaturas.style.marginTop = `${Math.max(130, espaco)}px`;
    }

    let linha: { x: number; y: number; w: number } | null = null;
    const linhaEl = root.querySelector('[data-assinatura-empresa]') as HTMLElement | null;
    if (espacoAssinatura && linhaEl) {
      const r = root.getBoundingClientRect();
      const l = linhaEl.getBoundingClientRect();
      linha = { x: (l.left - r.left) / r.width, y: (l.top - r.top) / r.height, w: l.width / r.width };
    }

    const medida = document.createElement('style');
    medida.textContent = CSS_MEDIDA_H2C;
    document.head.appendChild(medida);
    try {
      const canvas = await html2canvas(root, {
        scale: 2, useCORS: true, backgroundColor: '#ffffff',
        // O html2canvas perde o que foi digitado nos campos e corta o texto dos
        // campos baixos. Na cópia fotografada, cada campo vira uma caixa de texto,
        // todas iguais: mesma letra, texto no meio da caixa, sem passar do limite.
        onclone: (doc) => {
          const origem = Array.from(root.querySelectorAll('input, textarea, select')) as HTMLInputElement[];
          const copia = Array.from(doc.getElementById('os-print')?.querySelectorAll('input, textarea, select') ?? []) as HTMLInputElement[];
          copia.forEach((c, i) => {
            const o = origem[i];
            if (!o) return;
            const caixa = caixaDoCampo(doc, o);
            if (caixa) c.replaceWith(caixa);
          });
        },
      });
      return { canvas, linha };
    } finally {
      medida.remove();
      noPrintEls.forEach(el => (el as HTMLElement).style.display = '');
      if (assinaturas) assinaturas.style.marginTop = '';
      root.style.width = larguraAntes;
      root.style.maxWidth = maximaAntes;
      delete root.dataset.foto;
      letra.remove();
      expandTextareas();
    }
  };

  /**
   * `leve`: imagem em JPEG. O PDF assinado vai para o banco e para o celular do
   * cliente; em PNG ele passava de 10 MB, em JPEG fica perto de 1 MB.
   */
  const montarPdf = (canvas: HTMLCanvasElement, leve = false) => {
    const imgData = leve ? canvas.toDataURL('image/jpeg', 0.85) : canvas.toDataURL('image/png');
    const pdf = new jsPDF('p', 'mm', 'a4');
    const area = areaNaFolha(canvas, pdf.internal.pageSize.getWidth(), pdf.internal.pageSize.getHeight());
    pdf.addImage(imgData, leve ? 'JPEG' : 'PNG', area.x, area.y, area.w, area.h);
    return { pdf, area };
  };

  const nomeArquivo = (prefixo = 'Pedido') => `${prefixo}_${osNumber || 'sem-numero'}_${cliente.nome || 'cliente'}.pdf`;

  const generatePDF = async () => {
    if (!printRef.current) return;
    setLoadingPdf(true);
    try {
      const { canvas } = await capturarPedido();
      const { pdf } = montarPdf(canvas);
      pdf.save(nomeArquivo());
      toast.success('PDF gerado com sucesso');
    } catch {
      toast.error('Erro ao gerar PDF');
    }
    setLoadingPdf(false);
  };

  /** Largura do selo em relação à página (o mesmo tamanho do admin). */
  const LARGURA_SELO = 0.36;

  /**
   * Botão "Assinar": fotografa o pedido e abre a página para escolher onde vai
   * a assinatura. Já sugere a posição em cima de "Responsável pelo atendimento".
   */
  const abrirAssinatura = async () => {
    if (!printRef.current) return;
    if (!user) { toast.error('Faça login primeiro'); return; }
    if (!cliente.nome) { toast.error('Preencha o nome do cliente'); return; }
    setAssinando(true);
    try {
      const { canvas, linha } = await capturarPedido(true);
      const { pdf, area } = montarPdf(canvas, true);
      const original = new Uint8Array(pdf.output('arraybuffer'));
      const folhaW = pdf.internal.pageSize.getWidth();
      const folhaH = pdf.internal.pageSize.getHeight();

      // Imagem da folha inteira, como ela sai no PDF.
      const pagina = document.createElement('canvas');
      pagina.width = Math.round(canvas.width * (folhaW / area.w));
      pagina.height = Math.round((pagina.width * folhaH) / folhaW);
      const g = pagina.getContext('2d')!;
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, pagina.width, pagina.height);
      const k = pagina.width / folhaW;
      g.drawImage(canvas, area.x * k, area.y * k, area.w * k, area.h * k);

      // Onde a linha "Responsável pelo atendimento" ficou na folha.
      const alturaSelo = alturaSeloNaPagina();
      const linhaX = linha ? (area.x + linha.x * area.w) / folhaW : 0.08;
      const linhaW = linha ? (linha.w * area.w) / folhaW : LARGURA_SELO;
      const linhaY = linha ? (area.y + linha.y * area.h) / folhaH : 0.85;
      setEscolha({
        original,
        imagem: pagina.toDataURL('image/jpeg', 0.8),
        posicao: {
          xRatio: linhaX + Math.max(0, (linhaW - LARGURA_SELO) / 2),
          yRatio: Math.max(0, linhaY - alturaSelo - 0.006),
          widthRatio: LARGURA_SELO,
        },
      });
    } catch (e) {
      console.error('[OS] Erro ao preparar a assinatura:', e);
      toast.error('Erro ao preparar o pedido para assinar');
    }
    setAssinando(false);
  };

  /** Altura do selo em fração da altura da folha A4. */
  const alturaSeloNaPagina = () => (LARGURA_SELO * PROPORCAO_SELO * 210) / 297;

  /** Clique na página: o selo fica centralizado onde a pessoa clicou. */
  const posicionarSelo = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    const h = alturaSeloNaPagina();
    setEscolha(atual => atual && {
      ...atual,
      posicao: {
        xRatio: Math.min(Math.max(x - LARGURA_SELO / 2, 0), 1 - LARGURA_SELO),
        yRatio: Math.min(Math.max(y - h / 2, 0), 1 - h),
        widthRatio: LARGURA_SELO,
      },
    });
  };

  /**
   * Aplica a assinatura padrão do admin onde foi escolhido, guarda no banco junto
   * com o pedido (o mesmo lugar do admin) e abre a janela de imprimir/salvar.
   */
  const confirmarAssinatura = async () => {
    if (!escolha || !user) return;
    setAssinando(true);
    try {
      // Assinar também salva o pedido no sistema (era o botão Salvar).
      const salvo = await salvarPedido({ limpar: false, avisar: false });
      if (!salvo) { setAssinando(false); return; }
      // Se a assinatura falhar daqui para frente, tentar de novo atualiza este
      // mesmo pedido em vez de criar outro.
      setCurrentOsId(salvo.id);
      const titulo = nomeArquivo('Pedido_assinado').replace(/\.pdf$/, '');
      const { original, posicao } = escolha;
      const assinante = carregarAssinante();
      const assinado = await assinarPdf(original, assinante, posicao, new Date(), titulo);

      const id = crypto.randomUUID();
      const path = `${id}.pdf`;
      const blob = new Blob([assinado.bytes as BlobPart], { type: 'application/pdf' });
      const { error: upErr } = await supabase.storage.from('signed-documents').upload(path, blob, { contentType: 'application/pdf' });
      if (upErr) throw upErr;

      const { error: insErr } = await bancoSemTipos.from('signed_documents').insert({
        id,
        name: `Pedido ${osNumber || 'sem número'} — ${cliente.nome}`,
        signed_path: path,
        verification_code: assinado.verificationCode,
        file_hash: assinado.signedHash,
        signer_name: assinante.name,
        signer_document: assinante.document,
        company_line: assinante.company,
        signatures: [{ id: 'pedido', page: assinado.pageCount, ...posicao }],
        page_count: assinado.pageCount,
        file_size: assinado.bytes.byteLength,
        created_by: user.id,
        service_order_id: salvo.id,
      });
      if (insErr) throw insErr;

      setEscolha(null);
      fetchAssinados();
      toast.success('Pedido salvo e assinado');
      // Abre a janela de imprimir com o pedido já assinado: dali dá para
      // imprimir ou "Salvar como PDF" escolhendo a pasta (igual ao Imprimir).
      imprimirPdf(assinado.bytes, titulo).catch(e => {
        // Sem a janela de imprimir: abre o PDF assinado numa aba, que tem salvar e imprimir.
        console.error('[OS] Erro ao abrir a impressão:', e);
        if (!window.open(URL.createObjectURL(blob), '_blank')) toast.error('Libere as janelas (pop-ups) deste site para ver o pedido assinado');
      });
      // Como o Salvar fazia: já deixa um pedido novo em branco, com o próximo número.
      clearForm(salvo.pedidos);
    } catch (e) {
      console.error('[OS] Erro ao assinar pedido:', e);
      toast.error('Erro ao assinar o pedido');
    }
    setAssinando(false);
  };

  const baixarAssinado = async (d: PedidoAssinado) => {
    const { data, error } = await supabase.storage.from('signed-documents').createSignedUrl(d.signed_path, 60);
    if (error || !data) { toast.error('Não foi possível abrir o pedido assinado'); return; }
    window.open(data.signedUrl, '_blank', 'noopener');
  };

  const handlePrint = () => {
    expandTextareas();
    const originalTitle = document.title;
    document.title = `Pedido_${osNumber || 'sem-numero'}_${cliente.nome || 'cliente'}`;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.print();
        document.title = originalTitle;
      });
    });
  };

  // History view
  if (view === 'history') {
    return (
      <div>
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => setView('form')} className="gap-1"><ArrowLeft size={14} /> Voltar</Button>
            <h1 className="text-lg font-bold text-foreground">Histórico de Ordens de Serviço</h1>
          </div>
          <Button onClick={() => { clearForm(); setView('form'); }} className="gap-1"><Plus size={14} /> Nova OS</Button>
        </div>
        {savedOrders.length === 0 ? (
          <div className="metric-card text-center py-12 text-muted-foreground">Nenhuma OS salva ainda</div>
        ) : (
          <div className="space-y-2">
            {savedOrders.map(os => (
              <div key={os.id} className="metric-card flex items-center justify-between">
                <div className="cursor-pointer flex-1" onClick={() => loadOS(os.id)}>
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full">OS #{os.os_number || '—'}</span>
                    <span className="font-semibold text-sm">{os.cliente_nome || 'Sem cliente'}</span>
                    {assinados[os.id] && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full" title={`Código ${assinados[os.id].verification_code}`}>
                        <BadgeCheck size={12} /> Assinado em {new Date(assinados[os.id].created_at).toLocaleDateString('pt-BR')}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-4 mt-1 text-xs text-muted-foreground">
                    <span>{new Date(os.created_at).toLocaleDateString('pt-BR')}</span>
                    <span className="font-mono font-medium text-foreground">{fmt(Number(os.total))}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  {assinados[os.id] && (
                    <button onClick={() => baixarAssinado(assinados[os.id])} className="text-muted-foreground hover:text-emerald-700 p-2" title="Abrir pedido assinado"><FileDown size={14} /></button>
                  )}
                  <button onClick={() => loadOS(os.id)} className="text-muted-foreground hover:text-primary p-2" title="Editar OS"><Pencil size={14} /></button>
                  <button onClick={() => deleteOS(os.id)} className="text-muted-foreground hover:text-destructive p-2" title="Excluir OS"><Trash2 size={14} /></button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <style>{`
        #os-print [data-print-mirror] { display: none; }
        #os-print [data-observacoes-print-text] { display: none; }
        @media print {
          body * { visibility: hidden; }
          #os-print, #os-print * { visibility: visible; }
          #os-print { position: absolute; left: 0; top: 0; width: 100%; padding: 8mm !important; font-size: 11px !important; }
          #os-print .print-compact { margin-bottom: 6px !important; padding: 6px !important; }
          #os-print .print-compact h3 { margin-bottom: 4px !important; padding-bottom: 4px !important; font-size: 11px !important; }
          #os-print input { height: 20px !important; font-size: 11px !important; padding: 1px 4px !important; }
          #os-print textarea { height: auto !important; min-height: 20px !important; max-height: none !important; overflow: visible !important; font-size: 11px !important; padding: 1px 4px !important; white-space: pre-wrap !important; word-wrap: break-word !important; display: block !important; }
          #os-print textarea[data-observacoes-print] { display: none !important; }
          #os-print [data-observacoes-print-text] {
            display: block !important;
            min-height: 20px !important;
            border: 1px solid #d1d5db !important;
            border-radius: 6px !important;
            padding: 1px 4px !important;
            font-size: 11px !important;
            white-space: pre-wrap !important;
            word-wrap: break-word !important;
          }
          #os-print [data-expandable] { display: none !important; }
          #os-print [data-print-mirror] {
            display: block !important;
            min-height: 18px !important;
            padding: 1px 4px !important;
            font-size: 11px !important;
            white-space: pre-wrap !important;
            word-wrap: break-word !important;
            word-break: break-word !important;
            overflow-wrap: break-word !important;
            overflow: visible !important;
            border: 1px solid #d1d5db !important;
            border-radius: 4px !important;
            line-height: 1.4 !important;
            width: 100% !important;
            box-sizing: border-box !important;
          }
          #os-print table td, #os-print table th { padding: 2px 4px !important; font-size: 11px !important; }
          #os-print .print-signatures { margin-top: 20px !important; gap: 2rem !important; margin-bottom: 0 !important; }
          .no-print { display: none !important; }
        }
      `}</style>

      <div className="min-h-screen bg-white">
        <div className="no-print bg-muted/30 border-b px-6 py-3 flex items-center justify-between sticky top-0 z-10">
          <h1 className="text-lg font-bold text-foreground">
            {currentOsId ? `Editando OS #${osNumber || '—'}` : 'Nova Ordem de Serviço'}
          </h1>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setView('history')} className="gap-1"><History size={14} /> Histórico</Button>
            <Button variant="outline" size="sm" onClick={() => clearForm()} className="gap-1"><Plus size={14} /> Nova</Button>
            <Button size="sm" onClick={abrirAssinatura} disabled={assinando} className="gap-1">
              <PenLine size={14} /> {assinando ? 'Preparando...' : 'Assinar'}
            </Button>
            <Button variant="outline" size="sm" onClick={generatePDF} disabled={loadingPdf} className="gap-1">
              <FileDown size={14} /> {loadingPdf ? 'Gerando...' : 'PDF'}
            </Button>
            <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1"><Printer size={14} /> Imprimir</Button>
          </div>
        </div>

        <div id="os-print" ref={printRef} className="max-w-4xl mx-auto p-8 bg-white text-black">
          {/* OS Number */}
          <div className="text-center mb-3">
            <div className="inline-flex items-center gap-2 text-xl font-bold">
              Pedido nº
              <Input value={osNumber} onChange={e => setOsNumber(e.target.value)} className="w-32 text-center font-bold border-b-2 border-t-0 border-x-0 rounded-none bg-transparent h-9 text-xl md:text-xl text-black" placeholder="00001" />
            </div>
          </div>

          {/* Header: Logo + Company with Lock */}
          <div className="border border-gray-300 rounded-lg p-3 mb-4 flex gap-4 relative print-compact">
            {/* Lock toggle button */}
            <button
              onClick={toggleEmpresaLock}
              className="no-print absolute top-2 right-2 p-1.5 rounded-lg hover:bg-gray-100 transition-colors"
              title={empresaLocked ? 'Desbloquear edição dos dados da empresa' : 'Travar dados da empresa'}
            >
              {empresaLocked ? (
                <Lock size={16} className="text-amber-600" />
              ) : (
                <Unlock size={16} className="text-gray-400" />
              )}
            </button>

            <div className="flex-shrink-0 flex items-center justify-center w-40">
              <img src={logoBlack} alt="Logo" className="h-12 object-contain" />
            </div>
            <div className="flex-1 grid grid-cols-1 gap-1 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold whitespace-nowrap w-32 text-right">Empresa / CNPJ:</span>
                <Input
                  value={empresa.nome}
                  onChange={e => updateEmpresa({ nome: e.target.value })}
                  disabled={empresaLocked}
                  className={`flex-1 h-7 text-sm border-gray-300 bg-transparent text-black ${empresaLocked ? 'opacity-80 cursor-default border-transparent' : ''}`}
                  placeholder="Nome da empresa"
                />
                <Input
                  value={empresa.cnpj}
                  onChange={e => updateEmpresa({ cnpj: e.target.value })}
                  disabled={empresaLocked}
                  className={`w-44 h-7 text-sm border-gray-300 bg-transparent text-black ${empresaLocked ? 'opacity-80 cursor-default border-transparent' : ''}`}
                  placeholder="CNPJ"
                />
              </div>
              {([
                ['telefone', 'Telefone'],
                ['endereco', 'Endereço'],
                ['email', 'E-mail'],
              ] as const).map(([k, label]) => (
                <div key={k} className="flex items-center gap-2">
                  <span className="font-semibold whitespace-nowrap w-32 text-right">{label}:</span>
                  <Input
                    value={empresa[k]}
                    onChange={e => updateEmpresa({ [k]: e.target.value })}
                    disabled={empresaLocked}
                    className={`flex-1 h-7 text-sm border-gray-300 bg-transparent text-black ${empresaLocked ? 'opacity-80 cursor-default border-transparent' : ''}`}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Client + Atendimento */}
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div className="border border-gray-300 rounded-lg p-3 print-compact">
              <h3 className="font-bold text-xs mb-2 text-center border-b border-gray-200 pb-1">Informações do Cliente</h3>
              <div className="space-y-1 text-xs">
                {/* Nome with autocomplete */}
                <div className="flex items-start gap-2 relative">
                  <span className="font-semibold w-24 text-right mt-1">Nome:</span>
                  <div className="flex-1 relative">
                    <Input
                      data-expandable
                      value={cliente.nome}
                      onChange={e => {
                        setCliente(p => ({ ...p, nome: e.target.value }));
                        searchClientes(e.target.value);
                      }}
                      onFocus={() => { if (cliente.nome.length >= 2) searchClientes(cliente.nome); }}
                      onBlur={() => setTimeout(() => setShowClienteSuggestions(false), 200)}
                      className="h-7 text-sm border-gray-300 bg-transparent text-black"
                      placeholder="Buscar cliente cadastrado..."
                    />
                    <div data-print-mirror>{cliente.nome || '\u00A0'}</div>
                    {showClienteSuggestions && clienteSuggestions.length > 0 && (
                      <div className="absolute z-50 left-0 right-0 top-full bg-white border border-gray-200 rounded-md shadow-lg max-h-40 overflow-y-auto no-print">
                        {clienteSuggestions.map((c, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="w-full text-left px-3 py-2 text-xs hover:bg-gray-100 flex justify-between items-center"
                            onMouseDown={e => {
                              e.preventDefault();
                              setCliente({ nome: c.nome, telefone: c.telefone, email: c.email, cpfCnpj: c.cpfCnpj, contato: c.contato });
                              setShowClienteSuggestions(false);
                            }}
                          >
                            <span className="font-medium text-black">{c.nome}</span>
                            {c.telefone && <span className="text-gray-500">{c.telefone}</span>}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                {/* Other client fields */}
                {([['telefone', 'Telefone'], ['email', 'E-mail'], ['cpfCnpj', 'CPF/CNPJ'], ['contato', 'Endereço']] as const).map(([k, l]) => (
                  <div key={k} className="flex items-start gap-2">
                    <span className="font-semibold w-24 text-right mt-1">{l}:</span>
                    <div className="flex-1">
                      <Input data-expandable value={cliente[k]} onChange={e => setCliente(p => ({ ...p, [k]: e.target.value }))} className="h-7 text-sm border-gray-300 bg-transparent text-black" />
                      <div data-print-mirror>{cliente[k] || '\u00A0'}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="border border-gray-300 rounded-lg p-3 print-compact">
              <h3 className="font-bold text-xs mb-2 text-center border-b border-gray-200 pb-1">Dados do Atendimento</h3>
              <div className="space-y-1 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-semibold w-24 text-right">Vendedor:</span>
                  <Input value={atendimento.vendedor} onChange={e => setAtendimento(p => ({ ...p, vendedor: e.target.value }))} className="flex-1 h-7 text-sm border-gray-300 bg-transparent text-black" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold w-24 text-right">Data:</span>
                  <Input type="date" value={atendimento.data} onChange={e => setAtendimento(p => ({ ...p, data: e.target.value }))} className="flex-1 h-7 text-sm border-gray-300 bg-transparent text-black" />
                  <Button type="button" variant="outline" size="sm" className="h-7 text-xs no-print" onClick={() => setAtendimento(p => ({ ...p, data: new Date().toISOString().split('T')[0] }))}>Hoje</Button>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold w-24 text-right">Hora:</span>
                  <Input type="time" value={atendimento.hora} onChange={e => setAtendimento(p => ({ ...p, hora: e.target.value }))} className="flex-1 h-7 text-sm border-gray-300 bg-transparent text-black" />
                  <Button type="button" variant="outline" size="sm" className="h-7 text-xs no-print" onClick={() => setAtendimento(p => ({ ...p, hora: new Date().toTimeString().slice(0, 5) }))}>Agora</Button>
                </div>
              </div>
            </div>
          </div>

          {/* Products & Services */}
          <div className="border border-gray-300 rounded-lg p-3 mb-4 print-compact">
            <h3 className="font-bold text-xs mb-2 text-center border-b border-gray-200 pb-1">Produtos e Serviços</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-gray-200">
                  <th className="text-left py-1.5 w-8">#</th>
                  <th className="text-left py-1.5">Produto / Serviço</th>
                  <th className="text-center py-1.5 w-24">Qtd</th>
                  <th className="text-center py-1.5 w-28">Preço</th>
                  <th className="text-right py-1.5 w-28">Subtotal</th>
                  <th className="w-10 no-print"></th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, idx) => {
                  const searchTerm = item.name.toLowerCase();
                  const suggestions = activeSearchId === item.id && searchTerm.length > 0
                    ? catalogProducts.filter(p => p.name.toLowerCase().includes(searchTerm))
                    : [];
                  return (
                    <tr key={item.id} className="border-b border-gray-100">
                      <td className="py-1.5 text-gray-500">{idx + 1}</td>
                      <td className="py-1.5 relative">
                        <Input
                          data-expandable
                          value={item.name}
                          onChange={e => { updateItem(item.id, 'name', e.target.value); setActiveSearchId(item.id); }}
                          onFocus={() => setActiveSearchId(item.id)}
                          onBlur={() => setTimeout(() => setActiveSearchId(null), 200)}
                          className="h-7 text-sm border-gray-300 bg-transparent text-black"
                          placeholder="Buscar produto ou digitar..."
                        />
                        <div data-print-mirror>{item.name || '\u00A0'}</div>
                        {suggestions.length > 0 && (
                          <div className="absolute z-50 left-0 right-0 top-full bg-white border border-gray-200 rounded-md shadow-lg max-h-40 overflow-y-auto no-print">
                            {suggestions.map(p => (
                              <button
                                key={p.id}
                                type="button"
                                className="w-full text-left px-3 py-2 text-xs hover:bg-gray-100 flex justify-between items-center"
                                onMouseDown={e => {
                                  e.preventDefault();
                                  updateItem(item.id, 'name', p.name);
                                  updateItem(item.id, 'price', p.sale_price);
                                  setActiveSearchId(null);
                                }}
                              >
                                <span className="font-medium text-black">{p.name}</span>
                                <span className="text-gray-500 font-mono">{fmt(p.sale_price)}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-1.5"><Input type="number" min={1} value={item.quantity} onChange={e => updateItem(item.id, 'quantity', Number(e.target.value))} className="h-7 text-sm text-center border-gray-300 bg-transparent text-black" /></td>
                      <td className="py-1.5"><Input type="number" min={0} step={0.01} value={item.price || ''} onChange={e => updateItem(item.id, 'price', Number(e.target.value))} className="h-7 text-sm text-center border-gray-300 bg-transparent text-black" placeholder="0,00" /></td>
                      <td className="py-1.5 text-right font-medium">{fmt(item.quantity * item.price)}</td>
                      <td className="py-1.5 text-center no-print"><button onClick={() => removeItem(item.id)} className="text-red-500 hover:text-red-700 p-1"><Trash2 size={14} /></button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="no-print mt-2">
              <Button type="button" variant="outline" size="sm" onClick={addItem} className="gap-1 text-xs"><Plus size={14} /> Adicionar Item</Button>
            </div>
            <div className="mt-2 border-t border-gray-200 pt-2 space-y-1 text-xs">
              <div className="flex justify-end items-center gap-4">
                <span className="font-semibold">Subtotal:</span>
                <span className="w-32 text-right font-medium">{fmt(subtotal)}</span>
              </div>
              {showDesconto ? (
                <div className="flex justify-end items-center gap-4">
                  <span className="font-semibold">Desconto:</span>
                  <Input type="number" min={0} step={0.01} value={desconto || ''} onChange={e => setDesconto(Number(e.target.value))} className="w-32 h-7 text-sm text-right border-gray-300 bg-transparent text-black" placeholder="0,00" />
                  <button onClick={() => { setShowDesconto(false); setDesconto(0); }} className="text-red-500 no-print"><Trash2 size={14} /></button>
                </div>
              ) : (
                <div className="flex justify-end no-print">
                  <Button type="button" variant="outline" size="sm" onClick={() => setShowDesconto(true)} className="gap-1 text-xs"><Plus size={14} /> Adicionar Desconto</Button>
                </div>
              )}
              <div className="flex justify-end items-center gap-4 text-sm font-bold border-t border-gray-300 pt-1">
                <span>Total OS:</span>
                <span className="w-32 text-right">{fmt(total)}</span>
              </div>
            </div>
          </div>

          {/* Payment */}
          <div className="border border-gray-300 rounded-lg p-3 mb-3 print-compact">
            <h3 className="font-bold text-xs mb-2 text-center border-b border-gray-200 pb-1">Forma de Pagamento</h3>
            <div className="flex gap-3 text-xs">
              <div className="flex-1"><Input value={formaPagamento} onChange={e => setFormaPagamento(e.target.value)} className="h-7 text-xs border-gray-300 bg-transparent text-black" placeholder="Ex: PIX, Cartão, Boleto..." /></div>
              <div className="flex-1"><Input value={descricaoPagamento} onChange={e => setDescricaoPagamento(e.target.value)} className="h-7 text-xs border-gray-300 bg-transparent text-black" placeholder="Descrição / Parcelas" /></div>
            </div>
          </div>

          {/* Observations */}
          <div className="border border-gray-300 rounded-lg p-3 mb-3 print-compact">
            <h3 className="font-bold text-xs mb-2 text-center border-b border-gray-200 pb-1">Observações</h3>
            <Textarea
              data-observacoes-print
              value={observacoes}
              onChange={e => {
                setObservacoes(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = e.target.scrollHeight + 'px';
              }}
              onFocus={e => { e.target.style.height = 'auto'; e.target.style.height = e.target.scrollHeight + 'px'; }}
              className="min-h-[50px] text-xs border-gray-300 bg-transparent text-black resize-none overflow-hidden"
              placeholder="Observações adicionais..."
              style={{ overflow: 'hidden' }}
            />
            <div data-observacoes-print-text>{observacoes || '\u00A0'}</div>
          </div>

          {/* Authorization */}
          <div className="mb-4">
            <p className="text-xs font-medium text-center bg-gray-100 border border-gray-300 rounded px-3 py-1.5">
              Autorizo e concordo com a realização dos serviços listados conforme o combinado.
            </p>
          </div>

          {/* Signatures */}
          <div className="grid grid-cols-2 gap-12 mt-16 mb-2 print-signatures">
            <div className="text-center"><div data-assinatura-empresa className="border-t border-black pt-2 mx-4"><span className="text-xs font-medium">Responsável pelo atendimento</span></div></div>
            <div className="text-center"><div className="border-t border-black pt-2 mx-4"><span className="text-xs font-medium">Cliente</span></div></div>
          </div>
        </div>
      </div>

      <Dialog open={!!escolha} onOpenChange={o => { if (!o && !assinando) setEscolha(null); }}>
        <DialogContent className="max-w-3xl max-h-[96vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Onde vai a assinatura?</DialogTitle>
            <DialogDescription>
              Clique no pedido para mudar a posição. A assinatura é a padrão do admin: {carregarAssinante().name}.
            </DialogDescription>
          </DialogHeader>
          {escolha && (
            <div
              data-pagina-assinatura
              onClick={posicionarSelo}
              className="relative mx-auto border border-gray-300 shadow-sm cursor-crosshair select-none bg-white"
              // A folha inteira cabe na tela, com os botões à vista, sem rolar.
              style={{ aspectRatio: '210 / 297', width: 'min(100%, calc((92vh - 190px) * 210 / 297))', containerType: 'inline-size' }}
            >
              <img src={escolha.imagem} alt="Pedido" className="absolute inset-0 w-full h-auto pointer-events-none" draggable={false} />
              <div
                data-selo-preview
                className="absolute pointer-events-none border border-[#c5a572] bg-[#fafaf5] overflow-hidden flex flex-col justify-center"
                style={{
                  left: `${escolha.posicao.xRatio * 100}%`,
                  top: `${escolha.posicao.yRatio * 100}%`,
                  width: `${escolha.posicao.widthRatio * 100}%`,
                  height: `${alturaSeloNaPagina() * 100}%`,
                  borderLeftWidth: pt(3),
                  paddingLeft: pt(5),
                  paddingRight: pt(4),
                  fontFamily: 'Helvetica, Arial, sans-serif',
                }}
              >
                {linhasDoSelo(carregarAssinante(), dataDoSelo(new Date()), '····-····-····').map(l => (
                  <div
                    key={l.texto}
                    className="whitespace-nowrap text-ellipsis"
                    // Corta só dos lados (nome comprido vira "…"); em cima e embaixo
                    // a letra aparece inteira, mesmo com a linha justa como no PDF.
                    style={{ overflowX: 'clip', overflowY: 'visible', fontSize: pt(l.tamanho), lineHeight: pt(l.altura), fontWeight: l.negrito ? 700 : 400, color: CORES_SELO[l.cor] }}
                  >
                    {l.texto}
                  </div>
                ))}
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setEscolha(null)} disabled={assinando}>Cancelar</Button>
            <Button onClick={confirmarAssinatura} disabled={assinando} className="gap-2">
              <PenLine size={16} /> {assinando ? 'Assinando...' : 'Assinar pedido'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </>
  );
}
