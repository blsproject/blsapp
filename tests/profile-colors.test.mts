import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_SETTINGS,labelPrims,parseHexColor,buildPages} from '../src/lib/label.ts';
import {pagesToPdf} from '../src/lib/pdf.ts';
const r={partId:'3001',name:'Brick 2 x 4',number:'3001'};
test('artwork ink colors are independent and retained in PDF',async()=>{
  for(const style of ['shaded','line','color'] as const){
    const s={...DEFAULT_SETTINGS,output:'a4' as const,style,shadeColor:'#ff0000',lineColor:'#0000ff',drawingColor:'#008000'};
    const p=labelPrims(r,s,42).filter(p=>p.t==='path');
    const rgb=p.flatMap(p=>[p.fillRgb,p.strokeRgb].filter(Boolean));
    assert.ok(rgb.length>0);
    const channel=style==='line'?2:style==='shaded'?0:1;
    assert.ok(rgb.some(c=>c![channel]>c![(channel+1)%3]));
    const pdf=await pagesToPdf(buildPages([{uid:'x',partId:'3001',qty:1}],s)).text();
    assert.match(pdf,/\brg\b|\bRG\b/);
  }
});
test('border color applies on supported media only and QR takes its own ink',()=>{
  for(const output of ['a4','avery5167','tape','avery4150'] as const){
    const p=labelPrims(r,{...DEFAULT_SETTINGS,output,border:true,borderColor:'#ff0000',showQr:true,qrColor:'#0055bf'},42).filter(p=>p.t==='path');
    assert.deepEqual(p[0].strokeRgb,output==='tape'||output==='avery4150'?undefined:parseHexColor('#ff0000'));
    const thermal=output==='tape'||output==='avery4150';
    assert.ok(p.filter(p=>p.crisp).every(p=>thermal?!p.fillRgb&&!p.strokeRgb:!p.strokeRgb),`QR ink on ${output}`);
    if(!thermal) assert.ok(p.filter(p=>p.crisp&&p.fill===0).every(p=>p.fillRgb?.join()==='0,0.3333333333333333,0.7490196078431373'));
  }
});
test('Start With falls back to an enabled type or number',()=>{
  const text=(showName:boolean,showNumber:boolean,emphasis:'name'|'number')=>labelPrims(r,{...DEFAULT_SETTINGS,showName,showNumber,emphasis},42).filter(p=>p.t==='text');
  assert.equal(text(false,true,'name')[0].text,'3001');
  assert.equal(text(true,false,'number')[0].text,'Brick');
  assert.ok(text(false,false,'number').every(p=>p.text==='2 x 4'));
});
