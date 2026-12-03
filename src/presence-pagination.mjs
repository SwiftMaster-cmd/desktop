// Sequential presentation pages; content/order are never discarded or stored separately.
export function paginateText(value,fits,firstFits=fits){
 const segment=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null,split=text=>segment?[...segment.segment(text)].map(x=>x.segment):Array.from(text),units=split(value);
 const pages=[];let offset=0;
 while(offset<units.length){const measure=predicate=>{let low=1,high=units.length-offset,best=0;while(low<=high){const middle=Math.floor((low+high)/2);if(predicate(units.slice(offset,offset+middle).join(''))){best=middle;low=middle+1;}else high=middle-1;}return best;};let best=measure(pages.length||firstFits===fits?fits:part=>fits(part)&&firstFits(part));
  // An exhausted remainder moves this text to the next page; it must not hide it.
  if(!best&&!pages.length&&firstFits!==fits)best=measure(fits);
  if(!best)throw Error('A readable line needs more room.');
  let end=offset+best;const chunk=units.slice(offset,end).join('');if(end<units.length){const last=[...chunk.matchAll(/\s+/gu)].at(-1);if(last&&last.index>chunk.length/2){const prefix=chunk.slice(0,last.index+last[0].length);end=offset+split(prefix).length;}}
  pages.push(units.slice(offset,end).join(''));offset=end;
 }
 return pages;
}
export function packPageHeights(heights,available){
 if(!Number.isFinite(available)||available<=0||heights.some(h=>!Number.isFinite(h)||h<0||h>available+.5))throw Error('Content exceeds the readable page area.');
 const pages=[];let page=[],used=0;for(let i=0;i<heights.length;i++){if(page.length&&used+heights[i]>available){pages.push(page);page=[];used=0;}page.push(i);used+=heights[i];}if(page.length)pages.push(page);return pages.length?pages:[[]];
}
