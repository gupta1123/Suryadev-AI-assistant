import assert from 'node:assert/strict';
import { it } from 'node:test';

Object.assign(process.env, {
  DOTENV_CONFIG_PATH:'/dev/null', SUPABASE_URL:'http://127.0.0.1:1',SUPABASE_SERVICE_ROLE_KEY:'fake-only',
  CUSTOMER_APPROVAL_MODE:'dashboard',DELIVERY_MODE:'test',TMT_MATERIAL_CONTROL_MODE:'dashboard',SAP_TMT_MATERIAL_IDS:'30000123',
  SAP_API_BASE_URL:'http://127.0.0.1:2/sap/opu/odata/sap',SAP_API_USERNAME:'fake',SAP_API_PASSWORD:'fake',SAP_EXPECTED_HOST:'127.0.0.1',
  WHATSAPP_TEST_RECIPIENTS:'917019339764',PAYMENT_TEST_RECIPIENTS:'917019339764',
});
const { assertManualJourneyAllowed } = await import('./journey-guard.js');
const { forgetSapFacts } = await import('./sap-balance.js');
const { startJourneySchema, listEligiblePaymentInvoices, clearEligiblePaymentCache, wasDeliveredToCustomer } = await import('./manual-journeys.js');
const { env } = await import('../../config/env.js');

it('requires explicit unpaid confirmation and a real balance, and nothing else', () => {
  const valid={confirmedUnpaid:true,outstandingAmount:700};
  assert.ok(startJourneySchema.safeParse(valid).success);
  for(const change of [{confirmedUnpaid:false},{outstandingAmount:0},{outstandingAmount:NaN},{outstandingAmount:1.001},{expectedDueDays:3},{recipient:'919999999999'}]) assert.equal(startJourneySchema.safeParse({...valid,...change}).success,false);
});

const delivered={job_type:'invoice_delivery',status:'completed',messages:{status:'delivered'}};
it('only an invoice the customer actually received counts as delivered',()=>{
  assert.equal(wasDeliveredToCustomer([delivered]),true);
  assert.equal(wasDeliveredToCustomer(delivered),true);
  assert.equal(wasDeliveredToCustomer([{...delivered,job_type:'manual_resend',messages:[{status:'read'}]}]),true);
  for(const jobs of [undefined,null,[],[{...delivered,status:'failed'}],[{...delivered,messages:{status:'failed'}}],[{...delivered,messages:{status:'queued'}}],[{...delivered,job_type:'payment_reminder'}]]) assert.equal(wasDeliveredToCustomer(jobs),false);
});

const day=(iso:string)=>`/Date(${Date.parse(iso+'T00:00:00Z')})/`;
const entry=(over:Record<string,unknown>)=>({FiscalYear:'2026',CompanyCode:'1000',Customer:'510191',ClearingAccountingDocument:'',...over});
const named=(url:URL,field:string)=>[...(url.searchParams.get('$filter')??'').matchAll(new RegExp(`\\b${field} eq '([^']+)'`,'g'))].map(match=>match[1]!);

it('eligible list is read-only, uses the SAP due date and balance, and leaves out paid, started, not-yet-due, unposted, Off-material and undelivered invoices',async(t)=>{
  forgetSapFacts();
  const writes:string[]=[];
  const asked:Record<string,string[][]>={headers:[],items:[]};
  const docs:Record<string,{accounting:string;due:string}>={ELIGIBLE:{accounting:'E',due:'2026-10-27'},OFF:{accounting:'O',due:'2026-10-27'},NOTDUE:{accounting:'N',due:'2099-01-01'},NOENTRY:{accounting:'',due:'2026-10-27'}};
  const http=t.mock.method(globalThis,'fetch',async(input: Parameters<typeof fetch>[0],init?:RequestInit)=>{
    const url=new URL(String(input));
    const path=url.pathname;
    if((init?.method??'GET')!=='GET'){writes.push(path);throw new Error('Discovery must never write');}
    if(path.includes('customer_messaging_settings'))return Response.json([
      {sap_customer_number:'510191',enabled:true,approved_phone:'918098868251',enabled_at:'2026-10-20T00:00:00Z'},
      {sap_customer_number:'OTHER',enabled:false,approved_phone:'919999999999',enabled_at:'2026-10-20T00:00:00Z'},
    ]);
    if(path.includes('system_settings'))return Response.json({settings:{combined_reminders:{minimumAmount:0},auto_payment_reminders:{enabled:false,customers:{'510191':{enabledAt:'x'}}},tmt_material_controls:{version:1,materials:{}}}});
    if(path.endsWith('/customers'))return Response.json([{sap_customer_number:'510191',display_name:'CASTLE BUILDERS'}]);
    const owner={display_name:'CASTLE BUILDERS',sap_customer_number:'510191'};
    if(path.endsWith('/invoices'))return Response.json([
      {sap_billing_document:'STARTED',customers:owner,payment_follow_up_cases:{id:1},communication_jobs:[delivered]},
      {sap_billing_document:'PAID',customers:owner,invoice_receivables:{payment_status:'paid',outstanding_amount:0},communication_jobs:[delivered]},
      {sap_billing_document:'ELIGIBLE',customers:owner,communication_jobs:[{job_type:'payment_reminder',status:'completed',messages:{status:'delivered'}},delivered]},
      {sap_billing_document:'OFF',customers:owner,communication_jobs:[delivered]},
      {sap_billing_document:'NOTDUE',customers:owner,communication_jobs:[delivered]},
      {sap_billing_document:'NOENTRY',customers:owner,communication_jobs:[delivered]},
      {sap_billing_document:'FAILEDSEND',customers:owner,communication_jobs:[{job_type:'invoice_delivery',status:'failed',messages:{status:'failed'}}]},
    ]);
    if(path.endsWith('/A_BillingDocument')){
      assert.ok(named(url,'BillingDocument').length,'SAP must be asked about named invoices, not a whole customer');
      asked.headers!.push(named(url,'BillingDocument'));
      return Response.json({d:{results:named(url,'BillingDocument').filter(number=>docs[number]).map(number=>({BillingDocument:number,SoldToParty:'510191',PayerParty:'510191',CompanyCode:'1000',FiscalYear:'2026',AccountingDocument:docs[number]!.accounting,InvoiceClearingStatus:'B',CustomerPaymentTerms:'Z002',BillingDocumentDate:day('2026-10-24'),CreationDate:day('2026-10-24'),CreationTime:'PT14H0M0S',TotalGrossAmount:'1000',TransactionCurrency:'INR'}))}});
    }
    if(path.endsWith('/A_OperationalAcctgDocItemCube')){
      const filter=url.searchParams.get('$filter')??'';
      if(filter.includes('InvoiceReference eq')||filter.includes('ClearingAccountingDocument eq'))return Response.json({d:{results:[]}});
      return Response.json({d:{results:Object.values(docs).filter(doc=>doc.accounting&&named(url,'AccountingDocument').includes(doc.accounting)).map(doc=>entry({AccountingDocument:doc.accounting,DebitCreditCode:'S',AmountInCompanyCodeCurrency:'600',NetDueDate:day(doc.due)}))}});
    }
    if(path.endsWith('/A_BillingDocumentItem')){asked.items!.push(named(url,'BillingDocument'));}
    if(path.endsWith('/A_BillingDocumentItem'))return Response.json({d:{results:named(url,'BillingDocument').map(number=>({BillingDocument:number,BillingDocumentItem:'10',Material:number==='OFF'?'30000032':'30000123'}))}});
    throw new Error('Unexpected discovery request: '+path);
  });
  try {
    const rows=await listEligiblePaymentInvoices();
    assert.deepEqual(rows.map(row=>row.invoiceNumber),['ELIGIBLE']);
    assert.equal(rows[0]!.payment,'partly_paid');
    assert.equal(rows[0]!.paymentTerms,'Z002');
    assert.equal(rows[0]!.dueDate,'2026-10-27');
    assert.equal(rows[0]!.amount,600,'the balance, not the invoice total');
    assert.equal(rows[0]!.invoiceAmount,1000);
    assert.equal(rows[0]!.hold,null);
    assert.equal(rows[0]!.remindersOn,true);
    assert.equal(rows[0]!.customerName,'CASTLE BUILDERS');
    assert.deepEqual(writes,[]);
    // A second build does not ask SAP again about what cannot have changed: invoices not due yet, and product lines.
    asked.headers!.length=0; asked.items!.length=0;
    clearEligiblePaymentCache();
    const again=await listEligiblePaymentInvoices();
    assert.deepEqual(again.map(row=>row.invoiceNumber),['ELIGIBLE']);
    const headerNumbers=asked.headers!.flat();
    assert.ok(!headerNumbers.includes('NOTDUE'),'an invoice known to be not due yet is not asked about again');
    assert.ok(headerNumbers.includes('ELIGIBLE')&&headerNumbers.includes('NOENTRY'),'invoices that could change are asked about again');
    assert.deepEqual(asked.items,[],'product lines already read are not read again');
  }finally{http.mock.restore();}
});

type Changes = { enabled?:boolean; status?:string; amount?:number; phone?:string; cancelled?:boolean; stopDuringSap?:boolean; source?:string; approvedRecipient?:string; tmt?:boolean; snapshot?:boolean; invoiceDate?:string; clearing?:string; hold?:boolean; sapOpen?:number; credit?:number; baseline?:number; off?:boolean; oldRule?:boolean; noEntry?:boolean; soldTo?:string };
for (const [label,changes,allowed] of [
  ['exact approved SAP customer outside old payment-test list',{},true],
  ['disabled customer',{enabled:false},false],
  ['payment reminders off for this customer',{off:true},false],
  ['paid journey',{status:'resolved'},false],
  ['paused journey',{status:'paused'},false],
  ['zero balance',{amount:0},false],
  ['balance changed after queuing',{amount:600},false],
  ['SAP phone changed',{phone:'919999999999'},false],
  ['cancelled SAP invoice',{cancelled:true},false],
  ['paid while SAP lookup is running',{stopDuringSap:true},false],
  ['forged test balance marked manual',{source:'test_fixture'},false],
  ['different queued recipient',{approvedRecipient:'919999999999'},false],
  ['disabled material',{tmt:false},false],
  ['missing rules snapshot',{snapshot:false},false],
  ['pre-cutoff invoice',{invoiceDate:'2026-10-19'},false],
  ['invoice fully paid in SAP',{clearing:'C'},false],
  ['part payment after the journey began',{sapOpen:400},false],
  ['unmatched money that covers the balance, even if it was there at the start',{credit:700,baseline:700},false],
  ['new unmatched money since the journey began',{credit:100,baseline:0},false],
  ['older unmatched money smaller than the balance',{credit:100,baseline:100},true],
  ['journey started under the old day rule',{oldRule:true},false],
  ['invoice that never reached the accounts',{noEntry:true},false],
  ['same invoice number belongs to another customer in SAP',{soldTo:'510154'},false],
  ['journey stopped or on hold',{hold:true},false],
] as [string,Changes,boolean][]) it(`manual dispatch checks ${label}`,async(t)=>{
  let status=changes.status??'active';
  let providerCalls=0;
  const http=t.mock.method(globalThis,'fetch',async(input: Parameters<typeof fetch>[0])=>{
    const u=new URL(String(input));
    const path=u.pathname;
    if(path.includes('payment_follow_up_cases'))return Response.json({id:1,invoice_id:2,status,resolved_at:status==='resolved'?'2026-10-27T00:00:00Z':null});
    if(path.includes('invoice_receivables'))return Response.json({outstanding_amount:changes.amount??700,payment_status:'open',due_date:'2026-10-27',raw_data:{source:changes.source??'user_confirmed',manual_payment_journey:true,journey_case_id:1,payment_test_cycle_id:'manual-journey-1',approved_recipient:changes.approvedRecipient??'918098868251',sap_unlinked_baseline:changes.baseline??0,...(changes.oldRule?{}:{due_date_source:'sap_net_due_date'}),...(changes.hold?{journey_hold:{reason:'stopped_by_user'}}:{}),...(changes.snapshot===false?{}:{journey_settings:{dueDays:3,firstReminderDelaySeconds:120,repeatReminderDelaySeconds:180,maximumReminders:3}})}});
    if(path.endsWith('/invoices'))return Response.json({id:2,sold_to_customer_id:1,sap_billing_document:'26ST000042',billing_document_type:'F2',billing_document_date:changes.invoiceDate??'2026-10-24',creation_datetime:'2026-10-24T14:00:00Z',is_cancelled:false,customers:[{sap_customer_number:'510191'}]});
    if(path.includes('customer_contacts'))return Response.json({id:1});
    if(path.includes('invoice_items'))return Response.json([{product_id:'30000123'}]);
    if(path.includes('system_settings'))return Response.json({settings:{combined_reminders:{minimumAmount:0},auto_payment_reminders:{enabled:false,customers:changes.off?{}:{'510191':{enabledAt:'x'}}},tmt_material_controls:{version:1,materials:{'30000123':{enabled:changes.tmt??true,description:'TMT',updatedAt:'2026-10-20T00:00:00Z',updatedBy:'test'}}}}});
    if(path.includes('customer_messaging_settings'))return Response.json({sap_customer_number:'510191',enabled:changes.enabled??true,approved_phone:'918098868251',enabled_at:'2026-10-20T00:00:00Z'});
    if(path.includes('internal_test_recipients'))return Response.json(null);
    if(path.endsWith('/A_BillingDocument')){if(changes.stopDuringSap)status='resolved';return Response.json({d:{results:[{BillingDocument:'26ST000042',SoldToParty:changes.soldTo??'510191',PayerParty:'510191',CompanyCode:'1000',FiscalYear:'2026',AccountingDocument:changes.noEntry?'':'94',TotalGrossAmount:'1000',TransactionCurrency:'INR',BillingDocumentIsCancelled:changes.cancelled??false,InvoiceClearingStatus:changes.clearing??'B'}]}});}
    if(path.endsWith('/A_OperationalAcctgDocItemCube')){
      const filter=u.searchParams.get('$filter')??'';
      if(filter.includes('InvoiceReference eq'))return Response.json({d:{results:[]}});
      if(filter.includes('ClearingAccountingDocument eq'))return Response.json({d:{results:changes.credit?[entry({AccountingDocument:'14',DebitCreditCode:'H',AmountInCompanyCodeCurrency:String(-changes.credit)})]:[]}});
      return Response.json({d:{results:[entry({AccountingDocument:'94',DebitCreditCode:'S',AmountInCompanyCodeCurrency:String(changes.sapOpen??700),NetDueDate:day('2026-10-27')})]}});
    }
    if(path.endsWith('/A_Customer'))return Response.json({d:{results:[{Customer:'510191'}]}});
    if(path.endsWith('/A_BusinessPartnerAddress'))return Response.json({d:{results:[{AddressID:'1'}]}});
    if(path.endsWith('/A_AddressPhoneNumber'))return Response.json({d:{results:[{PhoneNumber:changes.phone??'918098868251',IsDefaultPhoneNumber:true}]}});
    providerCalls++; throw new Error('Unexpected non-mocked request: '+path);
  });
  try {
    const check=()=>assertManualJourneyAllowed(1,2,'918098868251','manual-journey-1',700);
    if(allowed) await check(); else await assert.rejects(check());
    assert.equal(providerCalls,0);
  }finally{http.mock.restore();}
});

it('manual mode never auto-starts a journey when an invoice is delivered',async(t)=>{
  const { handOffSentInvoiceToPaymentSchedule }=await import('./handoff.js');
  assert.equal(env.PAYMENT_JOURNEY_MODE,'manual');
  const http=t.mock.method(globalThis,'fetch',async(input: Parameters<typeof fetch>[0],init?:RequestInit)=>{
    assert.equal(init?.method??'GET','GET','Invoice delivery must not write a journey');
    const path=new URL(String(input)).pathname;
    if(path.endsWith('/communication_jobs'))return Response.json({id:1,job_type:'invoice_delivery',customer_id:1,primary_invoice_id:2,metadata:{actual_recipient:'918098868251'}});
    if(path.endsWith('/customers'))return Response.json({id:1,sap_customer_number:'510191',display_name:'Castle'});
    if(path.endsWith('/invoices'))return Response.json({id:2,sap_billing_document:'26ST000042'});
    if(path.endsWith('/invoice_documents'))return Response.json({id:1});
    if(path.endsWith('/provider_integrations'))return Response.json({id:1});
    throw new Error('Unexpected read during invoice handoff '+path);
  });
  try { await handOffSentInvoiceToPaymentSchedule(1,'2026-10-27T00:00:00Z'); }
  finally { http.mock.restore(); }
});
