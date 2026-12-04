import { useEffect, useMemo, useState } from "react";
import { Check, Download, MapPin, Save, Settings2, Trash2, Upload, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import ComprasLixeira from "./ComprasLixeira";

type ItemAnalise = {
  codigo: string;
  item: string;
  grupo: string;
  vendaPeriodo: number;
  estoqueAtual: number;
  necessidadeBruta: number;
  quantidadeCompra: number;
  ladoIndividual?: string | null;
  motivoRevisao?: string | null;
  especificacao?: string | null;
};

type Aba = "cotacao" | "pedidos" | "historico" | "fornecedores";

const LOJAS_PECAS = [
  { id: 1, nome: "Joinville" },
  { id: 2, nome: "Blumenau" },
  { id: 3, nome: "São José" },
  { id: 4, nome: "Florianópolis" },
  { id: 6, nome: "São Leopoldo" },
  { id: 7, nome: "Gravataí" },
] as const;

// Grupos para marcar rápido os fornecedores de cada região.
const LOJAS_SC = [1, 2, 3, 4];
const LOJAS_RS = [6, 7];
function nomesLojasPecas(ids: number[]) {
  if (!ids.length) return "Todas as lojas";
  return ids.map((id) => LOJAS_PECAS.find((l) => l.id === id)?.nome || `Loja ${id}`).join(", ");
}

function moeda(v: number) {
  return Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function baixar(nome: string, mime: string, base64: string) {
  const s = atob(base64); const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) bytes[i] = s.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = document.createElement("a"); a.href = url; a.download = nome; a.click(); URL.revokeObjectURL(url);
}

async function toBase64(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer()); let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

// tipo "amortecedores": mesmas telas com as tabelas de amortecedores, sem o limite de valor (OK/Negar)
// e com a aplicação (carros) embaixo do item.
// bloqueioSalvar: motivo para não deixar salvar o planejamento ainda (ex.: falta o estoque dos itens de estoque mínimo).
export default function ComprasPecasCotacao({ itens, arquivoNome, onTrocarCidade, onLojaChange, tipo = "pecas", bloqueioSalvar }: { itens: ItemAnalise[]; arquivoNome: string; onTrocarCidade?: () => void; onLojaChange?: (lojaId: string) => void; tipo?: "pecas" | "amortecedores"; bloqueioSalvar?: string | null }) {
  const api = tipo === "amortecedores" ? trpc.compras.amortecedores : trpc.compras.pecas;
  const utils = trpc.useUtils();
  const [aba, setAba] = useState<Aba>("cotacao");
  const [planejamentoId, setPlanejamentoId] = useState<number | null>(null);
  const [novoFornecedor, setNovoFornecedor] = useState("");
  const [fornecedorModal, setFornecedorModal] = useState<any | null>(null);
  // Exclusão protegida por senha (conferida no servidor).
  const [exclusao, setExclusao] = useState<{ tipo: "pedidos" | "planejamento"; id: number; lojaId?: any; texto: string } | null>(null);
  const [senhaExclusao, setSenhaExclusao] = useState("");
  const [local, setLocal] = useState<Record<string, string>>({});
  const [quantidadeLocal, setQuantidadeLocal] = useState<Record<string, string>>({});
  const [lojaId, setLojaId] = useState("1");
  const [filtroLojaHistorico, setFiltroLojaHistorico] = useState("todas");
  useEffect(() => {
    onLojaChange?.(lojaId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lojaId]);
  const [mensagem, setMensagem] = useState("");
  const [erro, setErro] = useState("");

  const lojasQ = trpc.lojas.list.useQuery(undefined, { retry: false });
  const fornecedoresQ = api.fornecedores.useQuery();
  const planosQ = api.planejamentos.useQuery();
  const lixeiraQ = api.lixeira.useQuery();
  const restaurarPlanejamento = api.restaurarPlanejamento.useMutation({
    onSuccess: async (d) => {
      setErro("");
      setMensagem(`Planejamento #${d.planejamentoId} restaurado. Ele voltou para o Histórico.`);
      setFiltroLojaHistorico("todas");
      await planosQ.refetch();
      await lixeiraQ.refetch();
    },
    onError: (e) => setErro(e.message),
  });

  const lojas = useMemo(() => {
    const recebidas = (lojasQ.data || []) as Array<{ id: number; nome: string }>;
    const porId = new Map(recebidas.map((loja) => [Number(loja.id), loja]));

    return LOJAS_PECAS.map((loja) => {
      const recebida = porId.get(loja.id);
      return recebida
        ? {
            ...loja,
            ...recebida,
            id: Number(recebida.id),
            nome: recebida.nome || loja.nome,
          }
        : { ...loja };
    });
  }, [lojasQ.data]);

  const lojaSelecionada =
    lojas.find((loja) => Number(loja.id) === Number(lojaId)) || lojas[0];

  const planosHistorico = useMemo(
    () =>
      (planosQ.data || []).filter(
        (plano: any) =>
          filtroLojaHistorico === "todas" ||
          Number(plano.lojaId || 0) === Number(filtroLojaHistorico)
      ),
    [planosQ.data, filtroLojaHistorico]
  );
  const detalheQ = api.detalhe.useQuery({ planejamentoId: planejamentoId || 0 }, { enabled: !!planejamentoId });
  const pedidosQ = api.pedidos.useQuery({ planejamentoId: planejamentoId || 0 }, { enabled: !!planejamentoId });

  const criarPlano = api.criarPlanejamento.useMutation({
    onSuccess: async (d) => { setPlanejamentoId(Number(d.planejamentoId)); setMensagem(`Planejamento #${d.planejamentoId} salvo.`); setErro(""); await fornecedoresQ.refetch(); await planosQ.refetch(); setAba("cotacao"); },
    onError: (e) => setErro(e.message),
  });
  const criarFornecedor = api.criarFornecedor.useMutation({ onSuccess: async()=>{setNovoFornecedor("");await fornecedoresQ.refetch();}, onError:(e)=>setErro(e.message) });
  const toggleFornecedor = api.definirFornecedorAtivo.useMutation({ onSuccess:async()=>{await fornecedoresQ.refetch();} });
  const atualizarQuantidade = api.atualizarQuantidade.useMutation({
    onSuccess: async (data) => {
      setQuantidadeLocal((atual) => {
        const novo = { ...atual };
        delete novo[String(data.itemId)];
        return novo;
      });
      setMensagem(`Quantidade atualizada para ${data.quantidadeFinal}.`);
      setErro("");
      await detalheQ.refetch();
      await planosQ.refetch();
    },
    onError: (e) => setErro(e.message),
  });
  const salvarCotacao = api.salvarCotacao.useMutation({ onSuccess:async()=>{await detalheQ.refetch();await planosQ.refetch();}, onError:(e)=>setErro(e.message) });
  const selecionar = api.selecionarFornecedor.useMutation({ onSuccess:async()=>{await detalheQ.refetch();}, onError:(e)=>setErro(e.message) });
  const menores = api.selecionarMenores.useMutation({ onSuccess:async(d)=>{setMensagem(`${d.selecionados} menor(es) preço(s) selecionado(s).`);await detalheQ.refetch();}, onError:(e)=>setErro(e.message) });
  const arquivoCotacao = api.arquivoCotacaoFornecedor.useMutation({ onSuccess:(d)=>baixar(d.nome,d.mime,d.base64), onError:(e)=>setErro(e.message) });
  const importarCotacao = api.importarCotacaoFornecedor.useMutation({ onSuccess:async(d)=>{setFornecedorModal(null);setMensagem(`${d.importados} preço(s) importado(s).${d.conversoes ? ` ${d.conversoes} código(s) do fornecedor guardados para o pedido.` : ""}`);await detalheQ.refetch();await planosQ.refetch();}, onError:(e)=>setErro(e.message) });
  const fechar = api.fecharPedidos.useMutation({ onSuccess:async(d)=>{setMensagem(d.jaSalvo?"Pedidos já estavam salvos.":`${d.pedidos} pedido(s) salvo(s).${d.semPreco?` ${d.semPreco} peça(s) sem preço em nenhum fornecedor ficaram fora do pedido.`:""}`);await pedidosQ.refetch();await planosQ.refetch();setAba("pedidos");}, onError:(e)=>setErro(e.message) });
  const arquivoPedido = api.arquivoPedido.useMutation({ onSuccess:(d)=>baixar(d.nome,d.mime,d.base64), onError:(e)=>setErro(e.message) });

  const excluirPedidos = api.excluirPedidosPlanejamento.useMutation({
    onSuccess: async (data) => {
      setMensagem(
        `${data.excluidos || 0} pedido(s) excluído(s). A cotação foi reaberta.`
      );
      setErro("");
      setExclusao(null);
      setSenhaExclusao("");
      await pedidosQ.refetch();
      await detalheQ.refetch();
      await planosQ.refetch();
      setAba("cotacao");
    },
    onError: (e) => setErro(e.message),
  });

  const excluirPlanejamento = api.excluirPlanejamento.useMutation({
    onSuccess: async (data) => {
      setMensagem(`Planejamento #${data.planejamentoId} enviado para a lixeira. Dá para restaurar no fim do Histórico.`);
      setErro("");
      setExclusao(null);
      setSenhaExclusao("");
      if (planejamentoId === Number(data.planejamentoId)) {
        setPlanejamentoId(null);
      }
      await planosQ.refetch();
      await lixeiraQ.refetch();
      setAba("historico");
    },
    onError: (e) => setErro(e.message),
  });

  // Na cotação aparecem só os fornecedores da loja do planejamento (sem loja marcada = todas).
  const lojaDaCotacao = Number(detalheQ.data?.planejamento?.lojaId || lojaId || 0);
  const fornecedores = useMemo(
    () => (fornecedoresQ.data || []).filter((x: any) => x.ativo && (!(x.lojas || []).length || (x.lojas || []).includes(lojaDaCotacao))),
    [fornecedoresQ.data, lojaDaCotacao]
  );
  const [novoFornecedorLojas, setNovoFornecedorLojas] = useState<number[]>([]);
  useEffect(() => {
    if (!lojaDaCotacao) return;
    setNovoFornecedorLojas(LOJAS_RS.includes(lojaDaCotacao) ? LOJAS_RS : LOJAS_SC.includes(lojaDaCotacao) ? LOJAS_SC : [lojaDaCotacao]);
  }, [lojaDaCotacao]);
  const definirLojasFornecedor = api.definirLojasFornecedor.useMutation({ onSuccess: async () => { await fornecedoresQ.refetch(); }, onError: (e) => setErro(e.message) });
  function alternarLojaFornecedor(f: any, alvo: number) {
    const atuais: number[] = f.lojas || [];
    const novas = atuais.includes(alvo) ? atuais.filter((x) => x !== alvo) : [...atuais, alvo];
    definirLojasFornecedor.mutate({ id: Number(f.id), lojas: novas.sort((a, b) => a - b) });
  }
  const quoteMap = useMemo(()=>{ const m=new Map<string,number>(); for(const q of detalheQ.data?.cotacoes || []) m.set(`${q.itemId}-${q.fornecedorId}`,Number(q.valor||0)); return m;},[detalheQ.data?.cotacoes]);

  // Preço que vai ser comprado (escolhido, ou o menor cotado) e se passa do limite que pede OK:
  // bucha acima de R$ 30, qualquer peça acima de R$ 100.
  function limiteDoItem(it: any) {
    const escolhido = Number(it.fornecedorSelecionadoId || 0);
    let preco = escolhido ? Number(quoteMap.get(`${it.id}-${escolhido}`) || it.precoSelecionado || 0) : 0;
    if (!preco) {
      for (const f of fornecedores as any[]) {
        const v = Number(quoteMap.get(`${it.id}-${f.id}`) || 0);
        if (v > 0 && (!preco || v < preco)) preco = v;
      }
    }
    const bucha = String(it.grupo || "").toUpperCase() === "BUCHA";
    const limite = bucha ? 30 : 100;
    const acima = tipo === "pecas" && preco > limite;
    return { preco, limite, acima, bucha, aprovacao: (it.aprovacaoValor || null) as "aprovado" | "negado" | null };
  }
  const definirAprovacao = api.definirAprovacao.useMutation({ onSuccess: async () => { setErro(""); await detalheQ.refetch(); }, onError: (e) => setErro(e.message) });
  const countMap = useMemo(()=>{ const m=new Map<number,number>(); for(const q of detalheQ.data?.cotacoes || []) m.set(Number(q.fornecedorId),(m.get(Number(q.fornecedorId))||0)+1); return m;},[detalheQ.data?.cotacoes]);

  function salvarPlanejamento(){
    if (!lojaSelecionada) {
      setErro("Selecione a cidade da compra.");
      return;
    }
    if (bloqueioSalvar) {
      setErro(bloqueioSalvar);
      return;
    }
    if (!itens.length) {
      setErro("Não há itens na lista. Importe o relatório da cidade antes de salvar o planejamento.");
      return;
    }
    if (!itens.some((x) => Number(x.quantidadeCompra || 0) > 0)) {
      setErro("Nenhum item está com quantidade de compra. Ajuste a Qtd interna de pelo menos um item antes de salvar.");
      return;
    }

    criarPlano.mutate({
      lojaId: Number(lojaSelecionada.id),
      lojaNome: lojaSelecionada.nome,
      arquivoNome: arquivoNome || null,
      itens: itens.map((x)=>({
        codigo:x.codigo,
        item:x.item,
        grupo:x.grupo,
        especificacao:x.especificacao||x.motivoRevisao||null,
        vendaPeriodo:Number(x.vendaPeriodo||0),
        estoqueAtual:Number(x.estoqueAtual||0),
        necessidade:Number(x.necessidadeBruta||0),
        quantidadeFinal:Number(x.quantidadeCompra||0),
        lado:x.ladoIndividual||null
      }))
    });
  }

  async function importar(file: File | null, fornecedorId:number){ if(!file||!planejamentoId)return; importarCotacao.mutate({planejamentoId,fornecedorId,arquivoNome:file.name,arquivoBase64:await toBase64(file)}); }

  return <section className="mt-5 rounded-3xl border border-fr-d4af37/20 bg-fr-090909 p-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-xs font-black uppercase tracking-[0.15em] text-fri-d4af37/60">COTAÇÃO E PEDIDOS</p>
        <h2 className="mt-1 text-xl font-black">Fluxo de fornecedores</h2>
        <p className="mt-1 text-xs text-gray-600">Quantidade de compra pode ser ajustada na coluna Qtd interna.</p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <div>
          <label className="mb-1 block text-[10px] font-black uppercase tracking-[0.08em] text-gray-600">
            Cidade da compra
          </label>
          <div className="relative">
            <MapPin className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-fri-d4af37" />
            <select
              value={lojaId}
              onChange={(e) => {
                const nova = e.target.value;
                if (nova === lojaId) return;
                const tinhaRelatorio = Boolean(arquivoNome);
                setLojaId(nova);
                // O relatório importado é de uma cidade: trocar a cidade tira ele da tela,
                // para não salvar o planejamento com os dados da cidade anterior.
                onTrocarCidade?.();
                setErro("");
                if (planejamentoId) {
                  // Planejamento aberto fecha (continua salvo) e abre o histórico da nova cidade.
                  setPlanejamentoId(null);
                  setFiltroLojaHistorico(nova);
                  setAba("historico");
                  setMensagem("Planejamento anterior continua salvo. Importe o relatório desta cidade ou abra um planejamento dela no Histórico.");
                } else if (tinhaRelatorio) {
                  setMensagem("Cidade trocada: o relatório anterior foi tirado da tela. Importe o relatório desta cidade.");
                }
              }}
              className="h-11 min-w-[190px] rounded-xl border border-white/10 bg-black/40 pl-9 pr-3 text-sm font-bold text-white disabled:opacity-60"
            >
              {lojas.map((loja) => (
                <option key={loja.id} value={String(loja.id)}>
                  {loja.nome}
                </option>
              ))}
            </select>
          </div>
        </div>

        {arquivoNome && !planejamentoId && (
          <button
            type="button"
            onClick={salvarPlanejamento}
            disabled={criarPlano.isPending || !lojaSelecionada}
            className="h-11 rounded-xl bg-fr-d4af37 px-4 text-sm font-black text-black disabled:opacity-50"
          >
            <Save className="mr-2 inline h-4 w-4"/>
            Salvar planejamento
          </button>
        )}

        {planejamentoId && (
          <div className="h-11 rounded-xl border border-fr-d4af37/20 bg-fr-d4af37/[0.04] px-4 py-3 text-xs font-black text-fri-f2d675">
            {detalheQ.data?.planejamento?.lojaNome || lojaSelecionada?.nome || "Cidade"}
          </div>
        )}
      </div>
    </div>

    {!arquivoNome && !planejamentoId && (
      <div className="mt-4 rounded-xl border border-fr-d4af37/15 bg-fr-d4af37/[0.03] px-4 py-3 text-sm text-gray-500">
        Selecione a cidade da compra e depois importe o relatório acima.
      </div>
    )}

    {(mensagem||erro)&&<div className={`mt-4 rounded-xl border px-4 py-3 text-sm ${erro?"border-rose-400/20 text-rose-200":"border-emerald-400/20 text-emerald-200"}`}>{erro||mensagem}</div>}

    <div className="mt-5 flex flex-wrap gap-2">{([['cotacao','Cotação'],['pedidos','Pedidos'],['historico','Histórico'],['fornecedores','Fornecedores']] as Array<[Aba,string]>).map(([v,l])=><button key={v} type="button" onClick={()=>setAba(v)} className={`rounded-xl px-4 py-2 text-xs font-black ${aba===v?"bg-fr-d4af37 text-black":"border border-white/10 text-gray-400"}`}>{l}</button>)}</div>

    {aba==='cotacao' && <div className="mt-5">
      {!planejamentoId ? <div className="rounded-2xl border border-white/[0.06] p-8 text-center text-gray-500">Salve o planejamento para iniciar a cotação.</div> : fornecedores.length===0 ? <div className="rounded-2xl border border-white/[0.06] p-8 text-center text-gray-500">Cadastre fornecedores na aba Fornecedores.</div> : <>
        <div className="mb-4 flex flex-wrap justify-end gap-2"><button type="button" onClick={()=>menores.mutate({planejamentoId})} className="h-10 rounded-xl border border-emerald-400/20 px-4 text-xs font-black text-emerald-200"><Check className="mr-2 inline h-4 w-4"/>Selecionar menores preços</button><button type="button" onClick={()=>fechar.mutate({planejamentoId})} className="h-10 rounded-xl bg-fr-d4af37 px-4 text-xs font-black text-black"><Save className="mr-2 inline h-4 w-4"/>Fechar cotação e salvar pedidos</button></div>
        <div className="overflow-x-auto"><table className="min-w-[950px] w-full text-xs"><thead className="bg-white/[0.025] text-[9px] uppercase text-gray-600"><tr><th className="px-3 py-3 text-left">Código</th><th className="px-3 py-3 text-left">Item</th><th className="px-3 py-3 text-right">Qtd interna</th>{fornecedores.map((f:any)=><th key={f.id} className="px-3 py-3 text-center"><button type="button" onClick={()=>setFornecedorModal(f)} className="font-black text-gray-300 hover:text-fri-f2d675">{f.nome}</button><span className="ml-2 rounded-full bg-white/[0.04] px-2 py-1">{countMap.get(Number(f.id))||0}/{detalheQ.data?.itens?.length||0}</span></th>)}</tr></thead><tbody>{(detalheQ.data?.itens||[]).map((it:any)=>{const lim=limiteDoItem(it);const pedido=detalheQ.data?.planejamento?.status==="pedido_salvo";return <tr key={it.id} className={`border-t border-white/[0.05] ${lim.acima&&!lim.aprovacao?"bg-rose-500/[0.10] shadow-[inset_3px_0_0_0_rgba(244,63,94,0.85)]":""} ${lim.acima&&lim.aprovacao==="negado"?"opacity-50":""}`}><td className={`px-3 py-3 font-black ${lim.acima&&lim.aprovacao==="negado"?"text-gray-500 line-through":"text-fri-f2d675"}`}>{it.codigo}</td><td className="px-3 py-3 font-bold"><span className={lim.acima&&lim.aprovacao==="negado"?"line-through":""}>{it.item}</span>{tipo==="amortecedores"&&<div className="mt-1 max-w-[420px] text-[11px] font-semibold leading-4 text-sky-200/80">{it.especificacao||"Sem aplicação cadastrada"}</div>}{lim.acima&&(<div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] font-black">{!lim.aprovacao&&<span className="rounded-full bg-rose-500/[0.15] px-2 py-0.5 text-rose-200">{lim.bucha?"Bucha":"Peça"} acima de {moeda(lim.limite)} • {moeda(lim.preco)} • aguardando OK</span>}{lim.aprovacao==="aprovado"&&<span className="rounded-full bg-emerald-400/[0.12] px-2 py-0.5 text-emerald-300">Aprovado ({moeda(lim.preco)})</span>}{lim.aprovacao==="negado"&&<span className="rounded-full bg-rose-500/[0.12] px-2 py-0.5 text-rose-300">Negado • não entra no pedido</span>}{!pedido&&lim.aprovacao!=="aprovado"&&<button type="button" disabled={definirAprovacao.isPending} onClick={()=>definirAprovacao.mutate({itemId:Number(it.id),aprovacao:"aprovado"})} className="rounded-lg bg-emerald-400 px-2 py-0.5 text-black disabled:opacity-50">✓ OK</button>}{!pedido&&lim.aprovacao!=="negado"&&<button type="button" disabled={definirAprovacao.isPending} onClick={()=>definirAprovacao.mutate({itemId:Number(it.id),aprovacao:"negado"})} className="rounded-lg border border-rose-400/40 px-2 py-0.5 text-rose-200 disabled:opacity-50">✕ Negar</button>}</div>)}</td><td className="px-3 py-2 text-right">
  <input
    type="number"
    min={0}
    step={1}
    inputMode="numeric"
    disabled={
      atualizarQuantidade.isPending ||
      detalheQ.data?.planejamento?.status === "pedido_salvo"
    }
    value={
      quantidadeLocal[String(it.id)] !== undefined
        ? quantidadeLocal[String(it.id)]
        : String(it.quantidadeFinal ?? 0)
    }
    onChange={(e) => {
      const valor = e.target.value.replace(/[^0-9]/g, "");
      setQuantidadeLocal((atual) => ({
        ...atual,
        [String(it.id)]: valor,
      }));
    }}
    onBlur={() => {
      const chave = String(it.id);
      const bruto =
        quantidadeLocal[chave] !== undefined
          ? quantidadeLocal[chave]
          : String(it.quantidadeFinal ?? 0);
      const quantidade = Math.max(0, Math.floor(Number(bruto || 0)));

      if (quantidade !== Number(it.quantidadeFinal || 0)) {
        atualizarQuantidade.mutate({
          itemId: Number(it.id),
          quantidadeFinal: quantidade,
        });
      } else {
        setQuantidadeLocal((atual) => {
          const novo = { ...atual };
          delete novo[chave];
          return novo;
        });
      }
    }}
    onKeyDown={(e) => {
      if (e.key === "Enter") e.currentTarget.blur();
    }}
    className="h-10 w-20 rounded-xl border border-fr-d4af37/25 bg-black/30 px-2 text-center font-black text-fri-f2d675 outline-none disabled:opacity-50"
    title="Quantidade de compra editável"
  />
</td>{fornecedores.map((f:any)=>{const key=`${it.id}-${f.id}`;const saved=quoteMap.get(key);const val=local[key]!==undefined?local[key]:(saved?Number(saved).toFixed(2).replace('.',','):'');const sel=Number(it.fornecedorSelecionadoId)===Number(f.id);return <td key={f.id} className={`px-3 py-2 ${sel?'bg-fr-d4af37/[0.06]':''}`}><div className="flex min-w-[190px] gap-2"><input value={val} placeholder="0,00" onChange={e=>setLocal(a=>({...a,[key]:e.target.value}))} onBlur={()=>{const n=Number(String(val).replace(/\./g,'').replace(',','.').replace(/[^0-9.-]/g,''));if(n>0)salvarCotacao.mutate({itemId:Number(it.id),fornecedorId:Number(f.id),valor:n});}} className="h-10 min-w-0 flex-1 rounded-xl border border-emerald-400/20 bg-black/30 px-3 text-right text-emerald-200 outline-none"/>{saved&&<button type="button" onClick={()=>selecionar.mutate({itemId:Number(it.id),fornecedorId:Number(f.id)})} className={`h-10 rounded-xl px-3 text-[10px] font-black ${sel?'bg-fr-d4af37 text-black':'border border-white/10 text-gray-400'}`}>{sel?'OK':'Escolher'}</button>}</div></td>})}</tr>})}</tbody>
        {/* Total do pedido de cada fornecedor (quantidade × preço), igual ao de pneus. Cada peça conta no fornecedor
            escolhido; sem escolha, no menor preço. Peça negada ou com quantidade 0 não entra, como no fechamento. */}
        {(()=>{
          const itensTotal=(detalheQ.data?.itens||[]).filter((it:any)=>Number(it.quantidadeFinal||0)>0&&it.aprovacaoValor!=="negado");
          const fornecedorDaPeca=(it:any)=>{
            const escolhido=Number(it.fornecedorSelecionadoId||0);
            if(escolhido&&quoteMap.get(`${it.id}-${escolhido}`)) return escolhido;
            let melhor=0;let melhorValor=Infinity;
            for(const f of [...fornecedores].sort((a:any,b:any)=>Number(a.id)-Number(b.id))){const v=Number(quoteMap.get(`${it.id}-${f.id}`)||0);if(v>0&&v<melhorValor){melhorValor=v;melhor=Number(f.id);}}
            return melhor;
          };
          const totais=fornecedores.map((f:any)=>{
            let valor=0,pecas=0,quantidade=0;
            for(const it of itensTotal){if(fornecedorDaPeca(it)!==Number(f.id))continue;const q=Number(it.quantidadeFinal||0);valor+=Number(quoteMap.get(`${it.id}-${f.id}`)||0)*q;pecas+=1;quantidade+=q;}
            return {valor,pecas,quantidade};
          });
          const totalGeral=totais.reduce((s:number,t:any)=>s+t.valor,0);
          const quantidadeTotal=totais.reduce((s:number,t:any)=>s+t.quantidade,0);
          const semPreco=itensTotal.filter((it:any)=>!fornecedorDaPeca(it)).length;
          return <tfoot><tr className="border-t-2 border-fr-d4af37/30 bg-fr-d4af37/[0.04]">
            <td className="px-3 py-3 align-top"><p className="text-[10px] font-black uppercase tracking-[0.08em] text-fri-d4af37/80">Total do pedido</p><p className="mt-1 text-sm font-black text-fri-f2d675">{moeda(totalGeral)}</p></td>
            <td className="px-3 py-3 align-top">{semPreco>0?<p className="text-[10px] font-black leading-4 text-amber-300">{semPreco} peça(s) sem nenhum preço • fica(m) fora do pedido</p>:<p className="text-[10px] font-black leading-4 text-emerald-300">Todas as peças com preço</p>}</td>
            <td className="px-3 py-3 text-right align-top"><p className="text-[10px] font-black uppercase text-gray-600">Qtd</p><p className="mt-1 text-sm font-black text-white">{quantidadeTotal}</p></td>
            {fornecedores.map((f:any,i:number)=>{const t=totais[i];return <td key={f.id} className="px-3 py-3 text-right align-top">{t.pecas>0?<><p className="text-sm font-black text-fri-f2d675">{moeda(t.valor)}</p><p className="mt-0.5 text-[10px] text-gray-500">{t.pecas} peça(s) • {t.quantidade} un.</p></>:<p className="text-[11px] text-gray-600">—</p>}</td>})}
          </tr></tfoot>;
        })()}
        </table></div>
      </>}
    </div>}

    {aba==='pedidos' && <div className="mt-5">
      {!planejamentoId ? (
        <div className="text-gray-500">Abra um planejamento pelo Histórico.</div>
      ) : (pedidosQ.data||[]).length===0 ? (
        <div className="rounded-2xl border border-white/[0.06] p-8 text-center text-gray-500">Nenhum pedido salvo.</div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.06] bg-white/[0.02] p-4">
            <div>
              <p className="font-black text-white">
                {detalheQ.data?.planejamento?.lojaNome || "Cidade não informada"}
              </p>
              <p className="mt-1 text-xs text-gray-600">
                Se precisar corrigir quantidades ou fornecedores, exclua os pedidos e reabra a cotação.
              </p>
            </div>
            <button
              type="button"
              disabled={excluirPedidos.isPending}
              onClick={() => {
                setSenhaExclusao(""); excluirPlanejamento.reset(); excluirPedidos.reset();
                setExclusao({
                  tipo: "pedidos",
                  id: Number(planejamentoId),
                  texto: `Excluir todos os pedidos do Planejamento #${planejamentoId}? A cotação será mantida e poderá ser refeita.`,
                });
              }}
              className="h-10 rounded-xl border border-rose-500/30 bg-rose-500/[0.06] px-4 text-xs font-black text-rose-300 disabled:opacity-50"
            >
              <Trash2 className="mr-2 inline h-4 w-4"/>
              Excluir pedidos e reabrir cotação
            </button>
          </div>

          <div className="grid gap-3 lg:grid-cols-3">
            {(pedidosQ.data||[]).map((p:any)=><div key={p.id} className="rounded-2xl border border-white/[0.07] p-4"><p className="text-xs text-gray-600">Fornecedor</p><h3 className="mt-1 text-xl font-black">{p.fornecedorNome}</h3><p className="mt-3 text-sm text-gray-500">{p.totalItens} itens • {p.totalQuantidade} unidades</p><p className="mt-2 text-2xl font-black text-fri-f2d675">{moeda(p.totalValor)}</p><button type="button" onClick={()=>arquivoPedido.mutate({pedidoId:Number(p.id)})} className="mt-4 h-10 rounded-xl bg-fr-d4af37 px-4 text-xs font-black text-black"><Download className="mr-2 inline h-4 w-4"/>Baixar pedido</button></div>)}
          </div>
        </>
      )}
    </div>}

    {aba==='historico' && <div className="mt-5">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.08em] text-gray-600">
            Filtrar por cidade
          </p>
          <select
            value={filtroLojaHistorico}
            onChange={(e) => setFiltroLojaHistorico(e.target.value)}
            className="mt-1 h-10 min-w-[190px] rounded-xl border border-white/10 bg-black/40 px-3 text-sm font-bold text-white"
          >
            <option value="todas">Todas as cidades</option>
            {lojas.map((loja) => (
              <option key={loja.id} value={String(loja.id)}>
                {loja.nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        {planosHistorico.map((p:any)=><div key={p.id} className="rounded-2xl border border-white/[0.07] p-4">
          <button
            type="button"
            onClick={()=>{
              setPlanejamentoId(Number(p.id));
              if (p.lojaId) setLojaId(String(p.lojaId));
              setAba(p.status==='pedido_salvo'?'pedidos':'cotacao');
            }}
            className="block w-full text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <p className="font-black">Planejamento #{p.id}</p>
              <span className="rounded-full border border-fr-d4af37/20 bg-fr-d4af37/[0.04] px-2 py-1 text-[9px] font-black text-fri-f2d675">
                {p.lojaNome || "Sem cidade"}
              </span>
            </div>
            <p className="mt-2 text-xs text-gray-500">{p.totalItens} itens • {p.totalQuantidade} unidades</p>
            <p className="mt-2 text-[11px] font-bold text-fri-f2d675">{p.status==='pedido_salvo'?'Pedido salvo':p.status==='cotacao'?'Em cotação':'Planejamento'}</p>
            <p className="mt-2 text-[11px] text-gray-600">{new Date(p.createdAt).toLocaleString('pt-BR')}</p>
          </button>

          <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.05] pt-3">
            {p.status === 'pedido_salvo' && (
              <button
                type="button"
                disabled={excluirPedidos.isPending}
                onClick={() => {
                  setSenhaExclusao(""); excluirPlanejamento.reset(); excluirPedidos.reset();
                  setExclusao({
                    tipo: "pedidos",
                    id: Number(p.id),
                    lojaId: p.lojaId,
                    texto: `Excluir os pedidos do Planejamento #${p.id}? A cotação será mantida.`,
                  });
                }}
                className="h-9 rounded-lg border border-rose-400/20 px-3 text-[11px] font-black text-rose-200 disabled:opacity-50"
              >
                Excluir pedido(s)
              </button>
            )}

            <button
              type="button"
              disabled={excluirPlanejamento.isPending}
              onClick={() => {
                setSenhaExclusao(""); excluirPlanejamento.reset(); excluirPedidos.reset();
                setExclusao({
                  tipo: "planejamento",
                  id: Number(p.id),
                  texto: `Excluir o Planejamento #${p.id}? Ele vai para a lixeira (com cotações e pedidos) e pode ser restaurado depois.`,
                });
              }}
              className="h-9 rounded-lg border border-rose-500/30 bg-rose-500/[0.06] px-3 text-[11px] font-black text-rose-300 disabled:opacity-50"
            >
              <Trash2 className="mr-1.5 inline h-3.5 w-3.5"/>
              Excluir planejamento
            </button>
          </div>
        </div>)}
      </div>
      <ComprasLixeira
        itens={(lixeiraQ.data || []) as any}
        carregando={lixeiraQ.isLoading}
        restaurando={restaurarPlanejamento.isPending}
        onRestaurar={(id) => restaurarPlanejamento.mutate({ planejamentoId: id })}
      />
    </div>}

    {aba==='fornecedores' && <div className="mt-5">
      <div className="flex gap-2"><input value={novoFornecedor} onChange={e=>setNovoFornecedor(e.target.value)} placeholder="Nome do fornecedor" className="h-11 flex-1 rounded-xl border border-white/10 bg-black/40 px-3 text-sm"/><button type="button" onClick={()=>novoFornecedor.trim()&&criarFornecedor.mutate({nome:novoFornecedor.trim(),lojas:novoFornecedorLojas})} className="h-11 rounded-xl bg-fr-d4af37 px-4 text-sm font-black text-black"><Settings2 className="mr-2 inline h-4 w-4"/>Adicionar</button></div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-black uppercase tracking-[0.06em] text-gray-600">Atende:</span>
        {LOJAS_PECAS.map((l)=>{const m=novoFornecedorLojas.includes(l.id);return <button key={l.id} type="button" onClick={()=>setNovoFornecedorLojas((a)=>a.includes(l.id)?a.filter((x)=>x!==l.id):[...a,l.id].sort((x,y)=>x-y))} className={`rounded-full border px-3 py-1 font-bold ${m?"border-fr-d4af37/40 bg-fr-d4af37/[0.12] text-fri-f2d675":"border-white/10 text-gray-500"}`}>{l.nome}</button>;})}
        <button type="button" onClick={()=>setNovoFornecedorLojas(LOJAS_SC)} className="rounded-full border border-sky-400/20 px-3 py-1 font-black text-sky-200">Lojas SC</button>
        <button type="button" onClick={()=>setNovoFornecedorLojas(LOJAS_RS)} className="rounded-full border border-sky-400/20 px-3 py-1 font-black text-sky-200">Lojas RS</button>
      </div>
      <p className="mt-1 text-[11px] text-gray-600">{novoFornecedorLojas.length?`O novo fornecedor vai aparecer só em: ${nomesLojasPecas(novoFornecedorLojas)}.`:"Sem loja marcada, o fornecedor aparece em todas as lojas."}</p>
      <div className="mt-4 grid gap-2 md:grid-cols-2">{(fornecedoresQ.data||[]).map((f:any)=><div key={f.id} className="rounded-xl border border-white/[0.07] px-4 py-3">
        <div className="flex items-center justify-between gap-3"><div><span className={f.ativo?'font-bold':'text-gray-600'}>{f.nome}</span><p className="mt-0.5 text-[11px] text-gray-500">{nomesLojasPecas(f.lojas||[])}</p></div><button type="button" onClick={()=>toggleFornecedor.mutate({id:Number(f.id),ativo:!f.ativo})} className="text-xs font-black text-fri-f2d675">{f.ativo?'Desativar':'Ativar'}</button></div>
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          {LOJAS_PECAS.map((l)=>{const m=(f.lojas||[]).includes(l.id);return <button key={l.id} type="button" disabled={definirLojasFornecedor.isPending} onClick={()=>alternarLojaFornecedor(f,l.id)} className={`rounded-full border px-2.5 py-0.5 font-bold disabled:opacity-50 ${m?"border-fr-d4af37/40 bg-fr-d4af37/[0.12] text-fri-f2d675":"border-white/10 text-gray-500"}`}>{l.nome}</button>;})}
          <button type="button" disabled={definirLojasFornecedor.isPending} onClick={()=>definirLojasFornecedor.mutate({id:Number(f.id),lojas:LOJAS_SC})} className="rounded-full border border-sky-400/20 px-2.5 py-0.5 font-black text-sky-200 disabled:opacity-50">Só SC</button>
          <button type="button" disabled={definirLojasFornecedor.isPending} onClick={()=>definirLojasFornecedor.mutate({id:Number(f.id),lojas:LOJAS_RS})} className="rounded-full border border-sky-400/20 px-2.5 py-0.5 font-black text-sky-200 disabled:opacity-50">Só RS</button>
          <button type="button" disabled={definirLojasFornecedor.isPending} onClick={()=>definirLojasFornecedor.mutate({id:Number(f.id),lojas:[]})} className="rounded-full border border-white/10 px-2.5 py-0.5 font-black text-gray-400 disabled:opacity-50">Todas</button>
        </div>
      </div>)}</div>
    </div>}

    {fornecedorModal&&planejamentoId&&<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"><div className="w-full max-w-xl rounded-3xl border border-white/10 bg-fr-0a0a0a p-5"><div className="flex items-start justify-between"><div><p className="text-[10px] font-black uppercase tracking-[0.16em] text-fri-d4af37/60">COTAÇÃO DO FORNECEDOR</p><h2 className="mt-1 text-2xl font-black">{fornecedorModal.nome}</h2><p className="mt-2 text-xs text-gray-500">{countMap.get(Number(fornecedorModal.id))||0}/{detalheQ.data?.itens?.length||0} preços recebidos</p></div><button type="button" onClick={()=>setFornecedorModal(null)} className="rounded-xl border border-white/10 p-2 text-gray-500"><X className="h-4 w-4"/></button></div><div className="mt-5 grid gap-3 sm:grid-cols-2"><button type="button" onClick={()=>arquivoCotacao.mutate({planejamentoId,fornecedorId:Number(fornecedorModal.id)})} className="rounded-2xl border border-fr-d4af37/20 p-5 text-left"><Download className="h-5 w-5 text-fri-f2d675"/><p className="mt-3 font-black">Baixar arquivo de cotação</p><p className="mt-1 text-xs text-gray-600">Código e item travados. Só o preço fica editável.</p></button><label className="cursor-pointer rounded-2xl border border-emerald-400/20 p-5"><Upload className="h-5 w-5 text-emerald-300"/><p className="mt-3 font-black">Anexar arquivo preenchido</p><p className="mt-1 text-xs text-gray-600">Os preços entram automaticamente.</p><input type="file" accept=".xlsx" className="hidden" onChange={e=>{void importar(e.target.files?.[0]||null,Number(fornecedorModal.id));e.currentTarget.value='';}}/></label></div></div></div>}
    {exclusao && (() => {
      const enviando = excluirPedidos.isPending || excluirPlanejamento.isPending;
      const confirmar = () => {
        if (!senhaExclusao.trim() || enviando) return;
        excluirPlanejamento.reset();
        excluirPedidos.reset();
        if (exclusao.tipo === "pedidos") {
          setPlanejamentoId(exclusao.id);
          if (exclusao.lojaId) setLojaId(String(exclusao.lojaId));
          excluirPedidos.mutate({ planejamentoId: exclusao.id, senha: senhaExclusao });
        } else {
          excluirPlanejamento.mutate({ planejamentoId: exclusao.id, senha: senhaExclusao });
        }
      };
      return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
        <div className="w-full max-w-md rounded-3xl border border-rose-500/20 bg-fr-0a0a0a p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[10px] font-black uppercase tracking-[0.16em] text-rose-300/70">EXCLUSÃO PROTEGIDA</p>
              <p className="mt-2 text-sm font-bold text-white">{exclusao.texto}</p>
            </div>
            <button type="button" onClick={() => { setExclusao(null); setSenhaExclusao(""); }} className="rounded-xl border border-white/10 p-2 text-gray-500"><X className="h-4 w-4"/></button>
          </div>
          <input
            type="password"
            autoFocus
            value={senhaExclusao}
            onChange={(e) => setSenhaExclusao(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") confirmar(); }}
            placeholder="Senha de exclusão"
            className="mt-4 h-11 w-full rounded-xl border border-white/10 bg-black/40 px-3 text-sm text-white"
          />
          {(excluirPlanejamento.error || excluirPedidos.error) && !enviando && (
            <div className="mt-3 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-3 py-2 text-xs font-bold text-rose-200">
              {(excluirPlanejamento.error || excluirPedidos.error)?.message}
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => { setExclusao(null); setSenhaExclusao(""); }} className="h-10 rounded-xl border border-white/10 px-4 text-xs font-black text-gray-400">Cancelar</button>
            <button type="button" disabled={!senhaExclusao.trim() || enviando} onClick={confirmar} className="h-10 rounded-xl border border-rose-500/30 bg-rose-500/[0.12] px-4 text-xs font-black text-rose-200 disabled:opacity-50">
              <Trash2 className="mr-2 inline h-4 w-4"/>{enviando ? "Excluindo..." : "Excluir"}
            </button>
          </div>
        </div>
      </div>;
    })()}
  </section>;
}
