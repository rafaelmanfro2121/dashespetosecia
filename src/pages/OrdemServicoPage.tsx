import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Printer, Save, FileDown, History, ArrowLeft, Lock, Unlock, Search, Pencil, PenLine, MessageCircle, Copy, BadgeCheck } from 'lucide-react';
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
import { assinarPdf, carregarAssinante, mensagemPedidoAssinado, PROPORCAO_SELO, whatsappDoCliente, type Posicao } from '@/lib/assinaturaPedido';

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

interface ResultadoEnvio {
  link: string;
  codigo: string;
  numero: string;
  cliente: string;
  telefone: string;
  arquivo: string;
  blobUrl: string;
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

/** O PDF assinado fica no bucket privado; o link enviado ao cliente vale 30 dias. */
const VALIDADE_LINK_S = 60 * 60 * 24 * 30;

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
  const [resultadoEnvio, setResultadoEnvio] = useState<ResultadoEnvio | null>(null);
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

  const saveOS = async () => {
    if (!user) { toast.error('Faça login primeiro'); return; }
    if (!cliente.nome) { toast.error('Preencha o nome do cliente'); return; }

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
      if (error) { toast.error('Erro ao atualizar'); return; }
      toast.success('OS atualizada');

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
      const { error } = await supabase.from('service_orders').insert(payload);
      if (error) { toast.error('Erro ao salvar'); return; }
      toast.success('OS salva com sucesso!');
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
    clearForm(freshOrders as SavedOS[] | undefined);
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
    expandTextareas();
    // Hide no-print elements
    const noPrintEls = root.querySelectorAll('.no-print');
    noPrintEls.forEach(el => (el as HTMLElement).style.display = 'none');

    // Show print mirrors, hide expandable inputs for PDF
    const expandableEls = root.querySelectorAll('[data-expandable]');
    const mirrorEls = root.querySelectorAll('[data-print-mirror]');
    const obsPrintTextEls = root.querySelectorAll('[data-observacoes-print-text]');
    const obsPrintEls = root.querySelectorAll('[data-observacoes-print]');

    expandableEls.forEach(el => (el as HTMLElement).style.display = 'none');
    mirrorEls.forEach(el => {
      const h = el as HTMLElement;
      h.style.display = 'block';
      h.style.minHeight = '18px';
      h.style.padding = '1px 4px';
      h.style.fontSize = '11px';
      h.style.whiteSpace = 'pre-wrap';
      h.style.wordBreak = 'break-word';
      h.style.overflowWrap = 'break-word';
      h.style.overflow = 'visible';
      h.style.border = '1px solid #d1d5db';
      h.style.borderRadius = '4px';
      h.style.lineHeight = '1.4';
    });
    obsPrintEls.forEach(el => (el as HTMLElement).style.display = 'none');
    obsPrintTextEls.forEach(el => {
      const h = el as HTMLElement;
      h.style.display = 'block';
      h.style.whiteSpace = 'pre-wrap';
      h.style.wordBreak = 'break-word';
      h.style.padding = '1px 4px';
      h.style.fontSize = '11px';
      h.style.border = '1px solid #d1d5db';
      h.style.borderRadius = '6px';
    });

    const assinaturas = root.querySelector('.print-signatures') as HTMLElement | null;
    if (espacoAssinatura && assinaturas) assinaturas.style.marginTop = '130px';

    let linha: { x: number; y: number; w: number } | null = null;
    const linhaEl = root.querySelector('[data-assinatura-empresa]') as HTMLElement | null;
    if (espacoAssinatura && linhaEl) {
      const r = root.getBoundingClientRect();
      const l = linhaEl.getBoundingClientRect();
      linha = { x: (l.left - r.left) / r.width, y: (l.top - r.top) / r.height, w: l.width / r.width };
    }

    try {
      const canvas = await html2canvas(root, {
        scale: 2, useCORS: true, backgroundColor: '#ffffff',
        // O html2canvas fotografa uma cópia da página, e nessa cópia o que foi
        // digitado nos campos se perde (o React guarda o valor na propriedade, não
        // no atributo). Sem isto, número do pedido, empresa, data, hora, produtos e
        // preços saíam em branco no PDF.
        onclone: (doc) => {
          const origem = Array.from(root.querySelectorAll('input, textarea, select')) as HTMLInputElement[];
          const copia = Array.from(doc.getElementById('os-print')?.querySelectorAll('input, textarea, select') ?? []) as HTMLInputElement[];
          copia.forEach((c, i) => {
            const o = origem[i];
            if (!o) return;
            const cs = getComputedStyle(o);
            if (cs.display === 'none' || cs.visibility === 'hidden') return;
            if (o.type === 'checkbox' || o.type === 'radio') { c.checked = o.checked; return; }
            if (o.tagName === 'TEXTAREA') { c.value = o.value; c.textContent = o.value; return; }
            const caixa = doc.createElement('div');
            caixa.textContent = textoDoCampo(o) || '\u00A0';
            Object.assign(caixa.style, {
              boxSizing: 'border-box', width: `${o.offsetWidth}px`, height: `${o.offsetHeight}px`,
              display: 'flex', alignItems: 'center',
              justifyContent: cs.textAlign === 'center' ? 'center' : cs.textAlign === 'right' ? 'flex-end' : 'flex-start',
              // Sem cortar embaixo: cortado, a vírgula de "8.629,20" parecia ponto.
              padding: '0 6px 3px', lineHeight: '1.2', overflow: 'visible', whiteSpace: 'nowrap',
              border: cs.border, borderRadius: cs.borderRadius, borderBottom: cs.borderBottom,
              fontSize: cs.fontSize, fontWeight: cs.fontWeight, fontFamily: cs.fontFamily, color: '#000',
              background: 'transparent', flexShrink: '0',
            });
            c.replaceWith(caixa);
          });
        },
      });
      return { canvas, linha };
    } finally {
      // Restore all elements
      noPrintEls.forEach(el => (el as HTMLElement).style.display = '');
      expandableEls.forEach(el => (el as HTMLElement).style.display = '');
      mirrorEls.forEach(el => { (el as HTMLElement).style.cssText = ''; });
      obsPrintEls.forEach(el => (el as HTMLElement).style.display = '');
      obsPrintTextEls.forEach(el => { (el as HTMLElement).style.cssText = ''; });
      if (assinaturas) assinaturas.style.marginTop = '';
    }
  };

  /**
   * `leve`: imagem em JPEG. O PDF assinado vai para o banco e para o celular do
   * cliente; em PNG ele passava de 10 MB, em JPEG fica perto de 1 MB.
   */
  const montarPdf = (canvas: HTMLCanvasElement, leve = false) => {
    const imgData = leve ? canvas.toDataURL('image/jpeg', 0.85) : canvas.toDataURL('image/png');
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
    pdf.addImage(imgData, leve ? 'JPEG' : 'PNG', 0, 0, pdfWidth, pdfHeight);
    return { pdf, pdfHeight, pageHeight };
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
      const { pdf, pdfHeight, pageHeight } = montarPdf(canvas, true);
      const original = new Uint8Array(pdf.output('arraybuffer'));

      // Imagem só da área que cabe na folha A4 (o que vai no PDF).
      const alturaPaginaPx = Math.min(canvas.height, Math.round((canvas.width * pageHeight) / pdf.internal.pageSize.getWidth()));
      const pagina = document.createElement('canvas');
      pagina.width = canvas.width; pagina.height = alturaPaginaPx;
      const g = pagina.getContext('2d')!;
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, pagina.width, pagina.height);
      g.drawImage(canvas, 0, 0);

      const alturaSelo = alturaSeloNaPagina();
      const linhaNaPagina = linha ? (linha.y * pdfHeight) / pageHeight : 0.85;
      setEscolha({
        original,
        imagem: pagina.toDataURL('image/jpeg', 0.8),
        posicao: {
          xRatio: linha ? linha.x + Math.max(0, (linha.w - LARGURA_SELO) / 2) : 0.08,
          yRatio: Math.max(0, linhaNaPagina - alturaSelo - 0.006),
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
   * com o pedido (o mesmo lugar do admin), baixa o PDF e deixa pronto para o WhatsApp.
   */
  const confirmarAssinatura = async () => {
    if (!escolha || !user) return;
    setAssinando(true);
    try {
      const { original, posicao } = escolha;
      const assinante = carregarAssinante();
      const assinado = await assinarPdf(original, assinante, posicao);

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
        service_order_id: currentOsId,
      });
      if (insErr) throw insErr;

      const { data: link } = await supabase.storage.from('signed-documents').createSignedUrl(path, VALIDADE_LINK_S);

      const arquivo = nomeArquivo('Pedido_assinado');
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl; a.download = arquivo; a.click();

      setEscolha(null);
      setResultadoEnvio({
        link: link?.signedUrl ?? '',
        codigo: assinado.verificationCode,
        numero: osNumber,
        cliente: cliente.nome,
        telefone: cliente.telefone,
        arquivo,
        blobUrl,
      });
      fetchAssinados();
      toast.success(`Pedido assinado — código ${assinado.verificationCode}`);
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

  const fecharResultado = () => {
    if (resultadoEnvio) URL.revokeObjectURL(resultadoEnvio.blobUrl);
    setResultadoEnvio(null);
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
            <Button variant="outline" size="sm" onClick={saveOS} className="gap-1"><Save size={14} /> Salvar</Button>
            <Button variant="outline" size="sm" onClick={generatePDF} disabled={loadingPdf} className="gap-1">
              <FileDown size={14} /> {loadingPdf ? 'Gerando...' : 'PDF'}
            </Button>
            <Button size="sm" onClick={handlePrint} className="gap-1"><Printer size={14} /> Imprimir</Button>
          </div>
        </div>

        <div id="os-print" ref={printRef} className="max-w-4xl mx-auto p-8 bg-white text-black">
          {/* OS Number */}
          <div className="text-center mb-3">
            <div className="inline-flex items-center gap-2 text-base font-bold">
              Pedido nº
              <Input value={osNumber} onChange={e => setOsNumber(e.target.value)} className="w-28 text-center font-bold border-b-2 border-t-0 border-x-0 rounded-none bg-transparent h-7 text-sm text-black" placeholder="00001" />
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
          <div className="no-print flex justify-center mt-6">
            <Button onClick={abrirAssinatura} disabled={assinando} className="gap-2">
              <PenLine size={16} /> {assinando ? 'Preparando...' : 'Assinar'}
            </Button>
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
              style={{ aspectRatio: '210 / 297', width: 'min(100%, calc((92vh - 190px) * 210 / 297))' }}
            >
              <img src={escolha.imagem} alt="Pedido" className="absolute inset-0 w-full h-auto pointer-events-none" draggable={false} />
              <div
                data-selo-preview
                className="absolute pointer-events-none border border-[#c5a572] bg-[#fafaf5]/95 pl-2 pr-1 py-1 overflow-hidden"
                style={{
                  left: `${escolha.posicao.xRatio * 100}%`,
                  top: `${escolha.posicao.yRatio * 100}%`,
                  width: `${escolha.posicao.widthRatio * 100}%`,
                  height: `${alturaSeloNaPagina() * 100}%`,
                  borderLeftWidth: 3,
                }}
              >
                <div className="text-[#c5a572] font-bold" style={{ fontSize: '0.55rem' }}>ASSINADO DIGITALMENTE</div>
                <div className="text-black font-bold leading-tight" style={{ fontSize: '0.7rem' }}>{carregarAssinante().name}</div>
                <div className="text-black leading-tight" style={{ fontSize: '0.55rem' }}>CNPJ/CPF: {carregarAssinante().document}</div>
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

      <Dialog open={!!resultadoEnvio} onOpenChange={o => { if (!o) fecharResultado(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><BadgeCheck className="text-emerald-600" size={20} /> Pedido assinado</DialogTitle>
            <DialogDescription>
              O PDF com a assinatura eletrônica da empresa foi baixado e ficou salvo junto com o pedido.
              Código de verificação: <strong className="font-mono text-foreground">{resultadoEnvio?.codigo}</strong>
            </DialogDescription>
          </DialogHeader>
          {resultadoEnvio && (() => {
            const msg = mensagemPedidoAssinado({ cliente: resultadoEnvio.cliente, numero: resultadoEnvio.numero, link: resultadoEnvio.link, codigo: resultadoEnvio.codigo });
            const numero = whatsappDoCliente(resultadoEnvio.telefone);
            const wa = `https://wa.me/${numero}?text=${encodeURIComponent(msg)}`;
            return (
              <>
                <pre className="whitespace-pre-wrap break-all rounded-lg bg-muted/50 p-3 text-xs text-foreground max-h-48 overflow-auto">{msg}</pre>
                {!numero && <p className="text-xs text-amber-700">O pedido está sem telefone do cliente: copie a mensagem e envie pelo WhatsApp.</p>}
                <p className="text-xs text-muted-foreground">O link do PDF vale por 30 dias. Depois disso, o pedido assinado continua no histórico.</p>
                <DialogFooter className="gap-2 sm:gap-2">
                  <Button variant="outline" size="sm" className="gap-1" onClick={async () => { await navigator.clipboard.writeText(msg); toast.success('Mensagem copiada'); }}>
                    <Copy size={14} /> Copiar mensagem
                  </Button>
                  {numero && (
                    <Button asChild size="sm" className="gap-1 bg-[#25D366] hover:bg-[#1ebe57] text-white">
                      <a href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle size={14} /> Enviar no WhatsApp</a>
                    </Button>
                  )}
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </>
  );
}
