// Shared observed-version validation; null means identity freshness cannot be verified.
export const safeSourceVersion=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:typeof value==='string'&&value.length<=64&&(/^\d{1,12}$/.test(value)||Number.isFinite(Date.parse(value)))?value:null;
