const db = require('../config/db');
const ejs = require('ejs');
const path = require('path');
const slugify = value => String(value || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
async function render(res, view, page, data) { const body = await ejs.renderFile(path.join(__dirname, '..', 'views', 'admin', `${view}.ejs`), data); return res.render('layouts/admin', { page, body }); }
exports.listSlides = async (_req,res) => { try { const [rows]=await db.query('SELECT * FROM hero_slides WHERE is_active=1 ORDER BY sort_order,id'); res.json(rows); } catch(e) { res.status(500).json({error:'Unable to load slider'}); } };
exports.adminSlides = async (_req,res) => { const [slides]=await db.query('SELECT * FROM hero_slides ORDER BY sort_order,id'); return render(res,'slides','slides',{slides}); };
exports.createSlide =
 async (req,res) =>
     { const {tagline,title1,title2,title3,description,image,button_text,button_url,sort_order}=req.body; if(!title1 || !(req.file?.filename || image)) return res.status(400).send('Slide title and image are required'); const img=req.file?`/uploads/products/${req.file.filename}`:image; await db.query('INSERT INTO hero_slides(tagline,title1,title2,title3,description,image,button_text,button_url,sort_order) VALUES(?,?,?,?,?,?,?,?,?)',[tagline||'',title1,title2||'',title3||'',description||'',img,button_text||'Shop Now',button_url||'/',Number(sort_order||0)]); res.redirect('/admin/slides'); };
exports.updateSlide = async (req,res) => { const {tagline,title1,title2,title3,description,image,button_text,button_url,sort_order,is_active}=req.body; const [old]=await db.query('SELECT image FROM hero_slides WHERE id=?',[req.params.id]); if(!old.length)return res.status(404).send('Slide not found'); await db.query('UPDATE hero_slides SET tagline=?,title1=?,title2=?,title3=?,description=?,image=?,button_text=?,button_url=?,sort_order=?,is_active=? WHERE id=?',[tagline||'',title1,title2||'',title3||'',description||'',req.file?`/uploads/products/${req.file.filename}`:(image||old[0].image),button_text||'Shop Now',button_url||'/',Number(sort_order||0),is_active==='0'?0:1,req.params.id]); res.redirect('/admin/slides'); };
exports.deleteSlide = async (req,res) => { await db.query('DELETE FROM hero_slides WHERE id=?',[req.params.id]); res.redirect('/admin/slides'); };
exports.listCategories = async (_req,res) => { try { const [rows]=await db.query('SELECT id,name,slug,description,image,sort_order FROM categories WHERE is_active=1 ORDER BY sort_order,name'); const [subs]=await db.query('SELECT id,category_id,name,slug,description,image,sort_order FROM subcategories WHERE is_active=1 ORDER BY sort_order,name'); res.json(rows.map(c=>({...c,subcategories:subs.filter(s=>Number(s.category_id)===Number(c.id))}))); } catch(e) { res.status(500).json({error:'Unable to load categories'}); } };
exports.adminCategories = async (req,res) => { const [categories]=await db.query('SELECT * FROM categories ORDER BY sort_order,name'); return render(res,'categories','categories',{categories,error:req.query.error || ''}); };
exports.createCategory = async (req,res) => { const name=String(req.body.name||'').trim(); if(!name)return res.redirect('/admin/categories'); const slug=slugify(req.body.slug||name); const image=req.file?`/uploads/products/${req.file.filename}`:(req.body.image||''); await db.query('INSERT INTO categories(name,slug,description,image,sort_order) VALUES(?,?,?,?,?)',[name,slug,req.body.description||'',image,Number(req.body.sort_order||0)]); res.redirect('/admin/categories'); };
// exports.updateCategory = async (req,res) => { const name=String(req.body.name||'').trim(); if(!name)return res.redirect('/admin/categories'); const [previous]=await db.query('SELECT name,image FROM categories WHERE id=?',[req.params.id]); if(previous.length && previous[0].name !== name) await db.query('UPDATE products SET category=? WHERE category=?',[name,previous[0].name]); const image=req.file?`/uploads/products/${req.file.filename}`:(req.body.image||previous[0]?.image||''); await db.query('UPDATE categories SET name=?,slug=?,description=?,image=?,sort_order=?,is_active=? WHERE id=?',[name,slugify(req.body.slug||name),req.body.description||'',image,Number(req.body.sort_order||0),req.body.is_active==='0'?0:1,req.params.id]); res.redirect('/admin/categories'); };
exports.updateCategory = async (req, res) => {
  try {
    console.log('========== CATEGORY IMAGE DEBUG ==========');
    console.log('BODY:', req.body);
    console.log('FILE:', req.file);
    console.log('===========================================');

    const name = String(req.body.name || '').trim();

    if (!name) {
      return res.redirect('/admin/categories');
    }

    const [previous] = await db.query(
      'SELECT name, image FROM categories WHERE id=?',
      [req.params.id]
    );

    if (!previous.length) {
      return res.status(404).send('Category not found');
    }

    if (previous[0].name !== name) {
      await db.query(
        'UPDATE products SET category=? WHERE category=?',
        [name, previous[0].name]
      );
    }

    const image = req.file
      ? `/uploads/products/${req.file.filename}`
      : (req.body.image || previous[0].image || '');

    console.log('OLD IMAGE:', previous[0].image);
    console.log('NEW IMAGE:', image);

    await db.query(
      `UPDATE categories
       SET name=?, slug=?, description=?, image=?, sort_order=?, is_active=?
       WHERE id=?`,
      [
        name,
        slugify(req.body.slug || name),
        req.body.description || '',
        image,
        Number(req.body.sort_order || 0),
        req.body.is_active === '0' ? 0 : 1,
        req.params.id
      ]
    );

    console.log('CATEGORY IMAGE UPDATED SUCCESSFULLY');

    res.redirect('/admin/categories');

  } catch (error) {
    console.error('CATEGORY UPDATE ERROR:', error);
    res.status(500).send(error.message);
  }
};
exports.deleteCategory = async (req,res) => { const [rows]=await db.query('SELECT COUNT(*) AS total FROM products WHERE category=(SELECT name FROM categories WHERE id=?)',[req.params.id]); if(Number(rows[0].total)>0) return res.redirect('/admin/categories?error=category-in-use'); await db.query('DELETE FROM categories WHERE id=?',[req.params.id]); res.redirect('/admin/categories'); };

exports.slideForm = async (req,res) => { const record=req.params.id? (await db.query('SELECT * FROM hero_slides WHERE id=?',[req.params.id]))[0][0] : null; if(req.params.id&&!record)return res.status(404).send('Slide not found'); const body=await ejs.renderFile(path.join(__dirname,'../views/admin/entity-form.ejs'),{entity:'hero slide',eyebrow:'Homepage / Hero slider',base:'/admin/slides',record,fields:[{name:'title1',label:'Main heading',required:true},{name:'tagline',label:'Tagline'},{name:'title2',label:'Heading line 2'},{name:'title3',label:'Highlight text'},{name:'description',label:'Description',type:'textarea',full:true},{name:'image_file',keep:'image',label:'Slide image',type:'file',required:!record,help:'Upload a wide landscape image.'},{name:'button_text',label:'Button text',value:'Shop Now'},{name:'button_url',label:'Button URL',value:'/'},{name:'sort_order',label:'Display order',type:'number',value:0},{name:'is_active',label:'Visibility',type:'select',value:1,options:[{value:1,label:'Visible'},{value:0,label:'Hidden'}]}]}); return res.render('layouts/admin',{page:'slides',body}); };
