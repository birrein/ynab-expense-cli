import test from 'node:test';
import assert from 'node:assert/strict';
import { validateStatementSeries } from './historical-amount-statement-series-policy.ts';
import { assertAuditedLineage } from './shared-installment-lineage-policy.ts';

type Snapshot = { id: string; account: string; date: string; amount: number; payee: string; category: string; notes: string; is_parent?: boolean; is_child?: boolean; transfer_id?: string | null; cleared: boolean; [key: string]: unknown };
type Series = { purchaseStatementId: string; number: number; total: number; previous: Snapshot; next?: Snapshot; previous2?: Snapshot; [key: string]: unknown };
type Candidate = { historicalExpenseAmountCorrection: true; currency: string; oldTransaction: Snapshot; newAmount: number; statementId: string; statementSeries: Series; evidence: string };
type State = { transactions: Snapshot[] };
type Ledger = Parameters<typeof assertAuditedLineage>[2];
type Metadata = { name: unknown; message: unknown; actual: unknown; expected: unknown; operator: unknown; code: unknown; generatedMessage: unknown };
type Mutation = (p: Candidate, s: State) => void;

const metadata = (e: assert.AssertionError): Metadata => Object.fromEntries(['name', 'message', 'actual', 'expected', 'operator', 'code', 'generatedMessage'].map(k => [k, e[k as keyof assert.AssertionError]])) as Metadata;
const simple = (message: string): Metadata => ({name:'AssertionError',message,actual:false,expected:true,operator:'==',code:'ERR_ASSERTION',generatedMessage:false});
const strict = (message: string, actual: unknown, expected: unknown): Metadata => ({name:'AssertionError',message,actual,expected,operator:'strictEqual',code:'ERR_ASSERTION',generatedMessage:false});
const fixture = (terminal = false) => {
  const number = terminal ? 12 : 11;
  const old: Snapshot = {id:'target',account:'a',date:'2024-09-19',amount:-14958400,payee:'merchant',category:'games',notes:`GAES ${number}/12 #cuotas`,is_parent:false,is_child:false,transfer_id:null,cleared:true};
  const previous: Snapshot = {...old,id:'previous',date:'2024-08-19',notes:`GAES ${number-1}/12 #cuotas`};
  const other: Snapshot = {...old,id:terminal?'earlier':'next',date:terminal?'2024-07-19':'2024-10-19',notes:`GAES ${terminal?number-2:number+1}/12 #cuotas`};
  const statementSeries: Series = {purchaseStatementId:'purchase_statement_123',number,total:12,previous,...terminal?{previous2:other}:{next:other}};
  const p: Candidate = {historicalExpenseAmountCorrection:true,currency:'CLP',oldTransaction:old,newAmount:terminal?-14958700:-14958300,statementId:'target_statement_123',statementSeries,evidence:'Operator inspected both distinct statements and exact installment series.'};
  const s: State = {transactions:[old,previous,other]};
  return {p,s,old,previous,other};
};
const clone = <T>(x:T):T => structuredClone(x);
function expectFailure(run:()=>void, expected:Metadata):void {
  assert.throws(run,(error:unknown)=>{
    assert.ok(error instanceof assert.AssertionError);
    assert.deepEqual(metadata(error),expected);
    return true;
  });
}

test('native statement-series policy preserves nonterminal and terminal acceptance',()=>{
  for(const terminal of [false,true]) {
    const f=fixture(terminal); const before=clone(f);
    validateStatementSeries(f.p,f.s,{},undefined);
    assert.deepEqual(f,before);
  }
});

test('native policy pins exact legacy metadata for invalid bounds, identities, and dates',()=>{
  const cases:Array<[Mutation,Metadata]>=[
    [(p)=>{p.statementSeries.number=1;},simple('Invalid installment number')],
    [(p)=>{p.statementSeries.total=121;},simple('Invalid installment number')],
    [(p)=>{p.statementSeries.extra=true;}, {name:'AssertionError',message:"Unexpected statement series fields\n+ actual - expected\n\n  [\n+   'extra',\n    'next',\n    'number',\n    'previous',\n    'purchaseStatementId',\n    'total'\n",actual:['extra','next','number','previous','purchaseStatementId','total'],expected:['next','number','previous','purchaseStatementId','total'],operator:'deepStrictEqual',code:'ERR_ASSERTION',generatedMessage:false}],
    [(p)=>{p.statementSeries.purchaseStatementId=p.statementId;},simple('Original and target statement IDs must be valid and distinct')],
    [(p)=>{p.newAmount+=1001;},simple('Statement-only amount correction exceeds rounding bounds')],
    [(p)=>{p.currency='USD';},simple('Statement-only amount correction exceeds rounding bounds')],
    [(p)=>{p.statementSeries.next!.date='2024-02-30';},simple('Invalid installment snapshot')],
    [(p)=>{p.statementSeries.next!.id=p.statementSeries.previous.id;},strict('Series identities overlap\n\n2 !== 3\n',2,3)],
    [(p)=>{p.statementSeries.previous.date='2024-07-19';},strict('Previous billing month mismatch\n\n2 !== 1\n',2,1)],
    [(p)=>{p.statementSeries.next!.date='2024-11-19';},strict('Next billing month mismatch\n\n2 !== 1\n',2,1)],
    [(p)=>{p.statementSeries.next!.notes='GAES 10/12 #cuotas';},strict('Installment number missing or ambiguous\n\n0 !== 1\n',0,1)],
    [(p)=>{p.statementSeries.previous.account='other';},simple('Neighbor identity mismatch')],
    [(_p,s)=>{s.transactions.push(clone(s.transactions[1]!));},strict('Neighbor missing or duplicated\n\n2 !== 1\n',2,1)],
  ];
  for(const [mutate,expected] of cases) {
    const f=fixture();mutate(f.p,f.s);
    expectFailure(()=>validateStatementSeries(f.p,f.s,{},undefined),expected);
  }
  const terminal=fixture(true);terminal.p.statementSeries.number=2;terminal.p.statementSeries.total=2;
  expectFailure(()=>validateStatementSeries(terminal.p,terminal.s,{},undefined),simple('Final installment needs two prior neighbors'));
});

test('native policy accepts same-month day variation when snapshots match',()=>{
  const f=fixture();
  f.p.statementSeries.previous.date='2024-08-02';f.p.statementSeries.next!.date='2024-10-30';
  f.s.transactions[1]!.date='2024-08-02';f.s.transactions[2]!.date='2024-10-30';
  const before=clone(f);
  validateStatementSeries(f.p,f.s,{},undefined);
  assert.deepEqual(f,before);
});

test('public classifier preserves repeated statement-series getter reads and exact rejection',async()=>{
  type Plan={action:string;id:string;oldAmount:number;newAmount:number;balanceDelta?:number};
  type PublicModule={classifyHistoricalAmount:(p:unknown,s:unknown,ledger:unknown)=>Plan};
  const {classifyHistoricalAmount}=await import(new URL('../../actual-historical-amount.mjs',import.meta.url).href) as PublicModule;
  const make=(changing:boolean)=>{
    const f=fixture();let reads=0,numberReads=0;
    const previous={...f.previous,date:'2024-08-02'},next={...f.other,date:'2024-10-30'};
    const statement:Series={purchaseStatementId:'purchase_statement_123',get number(){reads++;numberReads++;return changing&&numberReads===2?1:11;},get total(){reads++;return 12;},previous,next};
    f.p.statementSeries=statement;
    const state={transactions:structuredClone([f.old,previous,next]),accounts:[{id:'a',closed:false,offbudget:false}],categories:[{id:'games'}],payees:[{id:'merchant',transfer_acct:false}],balances:{a:-44875200}};
    return {p:f.p,state,reads:()=>reads,numberReads:()=>numberReads};
  };
  const changing=make(true);
  expectFailure(()=>classifyHistoricalAmount(changing.p,changing.state,{}),simple('Invalid installment number'));
  assert.equal(changing.numberReads(),2);
  assert.equal(changing.reads(),3);
  const stable=make(false);
  assert.deepEqual(classifyHistoricalAmount(stable.p,stable.state,{}),{action:'correct',id:'target',oldAmount:-14958400,newAmount:-14958300,balanceDelta:100});
  assert.equal(stable.reads(),14);
});

test('native policy accepts only an exact audited neighbor retry',()=>{
  const f=fixture();
  const original=clone(f.previous), changed={...original,amount:-14958000};
  f.s.transactions[1]=changed;
  const ledger:Ledger={historicalExpenseAmountCorrections:{[original.id]:{candidate:{historicalExpenseAmountCorrection:true,currency:'CLP',oldTransaction:original,newAmount:changed.amount},verifiedAt:'2024-09-20T12:00:00.000Z',backup:'/backup',status:'complete'}}};
  validateStatementSeries(f.p,f.s,ledger,{verifiedAt:'2024-09-19T12:00:00.000Z'});
});
