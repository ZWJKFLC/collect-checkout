import {build} from 'esbuild'
import {mkdir,copyFile,readFile,writeFile} from 'node:fs/promises'
for (const folder of ['host','../docs']) {
  await mkdir(folder,{recursive:true})
  for(const file of ['index.html','checkout.css']) await copyFile(file,folder+'/'+file)
  await build({entryPoints:['app.js'],bundle:true,platform:'browser',minify:true,legalComments:'linked',
    define:{DEMO:String(folder!=='host'),SHOP_DEMO:'false'},outfile:folder+'/checkout.js'})
}
await writeFile('../docs/.nojekyll','')
const index = await readFile('index.html','utf8')
const entry = '<a href="./shop/">Shop demo · 试付领示例码 ↗</a>'
await writeFile('../docs/index.html',index.replace('<div id="welcome" hidden>', '<div id="welcome" hidden>\n' + entry))
await mkdir('../docs/shop',{recursive:true})
for(const file of ['index.html','shop.css','mark.svg']) await copyFile('shop/'+file,'../docs/shop/'+file)
await build({entryPoints:['shop/shop.js'],bundle:true,platform:'browser',minify:true,legalComments:'linked',
  define:{SHOP_DEMO:'true'},outfile:'../docs/shop/shop.js'})
