import {build} from 'esbuild'
import {mkdir,copyFile,writeFile} from 'node:fs/promises'
for (const folder of ['host','../docs']) {
  await mkdir(folder,{recursive:true})
  for(const file of ['index.html','checkout.css']) await copyFile(file,folder+'/'+file)
  await build({entryPoints:['app.js'],bundle:true,platform:'browser',minify:true,legalComments:'linked',
    define:{DEMO:String(folder!=='host')},outfile:folder+'/checkout.js'})
}
await writeFile('../docs/.nojekyll','')
