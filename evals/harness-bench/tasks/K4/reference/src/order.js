const compare=(x,y)=>x===y ? 0 : x<y ? -1 : 1;
export const sort=rows=>rows.sort((a,b)=>compare(a.warehouse,b.warehouse) || compare(a.sku,b.sku));
