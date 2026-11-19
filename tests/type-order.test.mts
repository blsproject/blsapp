import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_SETTINGS,labelPrims,labelLength,TAPES,textWidth,type Settings} from '../src/lib/label.ts';
const part={partId:'3001',name:'Brick 2 x 4',number:'3001'};
const text=(s:Settings,w=42)=>labelPrims(part,s,w).filter(p=>p.t==='text');
test('part size leads type inline and wrapped; part number can still lead both',()=>{
  assert.deepEqual(text({...DEFAULT_SETTINGS,showDrawing:false,emphasis:'size',typePlacement:'right'}).map(t=>t.text),['2 x 4','Brick','3001']);
  assert.deepEqual(text({...DEFAULT_SETTINGS,showDrawing:false,emphasis:'number',typePlacement:'right'}).map(t=>t.text),['3001','2 x 4','Brick']);
  assert.deepEqual(text({...DEFAULT_SETTINGS,showDrawing:false,typePlacement:'left'}).map(t=>t.text),['Brick','2 x 4','3001']);
  const rows=text({...DEFAULT_SETTINGS,showDrawing:false,emphasis:'size',typePlacement:'right',tape:36,length:20},20);
  assert.equal(rows[0].text,'2 x 4');
  assert.ok(rows[0].y<rows[1].y);
});
test('both type placements fit all tapes and auto length',()=>{
  for(const {w:tape} of TAPES)for(const typePlacement of ['left','right'] as const)for(const emphasis of ['name','size','number'] as const){
    const s={...DEFAULT_SETTINGS,tape,typePlacement,emphasis,lengthMode:'auto' as const};
    const len=labelLength(part,s);
    for(const p of text(s,len)) assert.ok(p.x+textWidth(p.text,p.size,p.bold)<=len+1e-6);
  }
});
