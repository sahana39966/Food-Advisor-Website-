$(function () {
  const S = { token: localStorage.getItem('fa_token'), user: JSON.parse(localStorage.getItem('fa_user') || 'null') };
  const esc = (s) => $('<div>').text(s == null ? '' : s).html();
  const getAllergens = (value) => {
    if (Array.isArray(value)) return value;
    if (!value) return [];

    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
};
  const stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));
   const priceLevel = (n) => ({
    1: 'Budget',
    2: 'Mid-range',
    3: 'Fine dining'
   }[Number(n)] || 'Not specified');

   const pounds = (n) => new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'GBP'
    }).format(Number(n));
  const vals = (f) => Object.fromEntries($(f).serializeArray().map((o) => [o.name, o.value.trim()]));
  const date = (d) => new Date(d).toLocaleDateString();

  function api(method, url, data) {
    return $.ajax({
      method, url, contentType: 'application/json',
      data: data ? JSON.stringify(data) : undefined,
      headers: S.token ? { Authorization: 'Bearer ' + S.token } : {},
    });
  }
  function toast(msg, isBad) {
    const t = $('<div class="toast">').toggleClass('bad', !!isBad).text(msg).appendTo('#toasts');
    setTimeout(() => t.remove(), 3500);
  }
  function setAuth(token, user) {
    S.token = token; S.user = user;
    if (token) { localStorage.setItem('fa_token', token); localStorage.setItem('fa_user', JSON.stringify(user)); }
    else { localStorage.removeItem('fa_token'); localStorage.removeItem('fa_user'); }
  }
  function fail(x) {
    toast((x.responseJSON && x.responseJSON.error) || 'Something went wrong. Try again.', true);
    if (x.status === 401 && S.token) { setAuth(null, null); location.hash = '#/login'; }
  }

  function nav() {
    const u = S.user;
    let h = '<a href="#/">Browse</a>';
    if (u && u.role === 'owner') h += '<a href="#/owner">My restaurants</a>';
    if (u && u.role === 'customer') h += '<a href="#/reviews">My reviews</a>';
    if (u && u.role === 'admin') h += '<a href="#/admin">Admin</a>';
    h += u
      ? `<a href="#/profile">${esc(u.name)}</a><button id="logout">Log out</button>`
      : '<a href="#/login">Log in</a><a href="#/register" class="cta">Sign up</a>';
    $('#nav').html(h);
  }
  function guard(role) {
    if (!S.user) { location.hash = '#/login'; return false; }
    if (role && S.user.role !== role) { $('#app').html('<p class="empty">You do not have access to this page.</p>'); return false; }
    return true;
  }
  function route() {
    nav();
    const [, page, id] = (location.hash || '#/').split('/');
    if (!page) return browse();
    if (page === 'r') return detail(id);
    if (page === 'login') return authForm('login');
    if (page === 'register') return authForm('register');
    if (page === 'profile') return guard() && profile();
    if (page === 'owner') return guard('owner') && owner(id);
    if (page === 'reviews') return guard('customer') && myReviews();
    if (page === 'admin') return guard('admin') && admin();
    $('#app').html('<p class="empty">Page not found.</p>');
  }
  $(window).on('hashchange', route);

 
  function card(r) {
    return `<article class="card">
      <h3><a href="#/r/${r.id}">${esc(r.name)}</a></h3>
      <div class="meta">${esc(r.cuisine)} · ${esc(r.location)} · <span class="price">${priceLevel(r.price_level)}</span></div>
      <div><span class="stars">${stars(r.avg_rating)}</span> <span class="meta">${r.review_count ? r.avg_rating + ' (' + r.review_count + ')' : 'No reviews yet'}</span></div>
      <p>${esc((r.description || '').slice(0, 110))}</p></article>`;
  }
  function browse() {
    const f = JSON.parse(sessionStorage.getItem('fa_filters') || '{}');
    const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${l}</option>`).join('');
    $('#app').html(`
      <section class="hero"><h1>Find where to eat next</h1><p>Search by dish, cuisine, area, rating and price, then read what other diners think.</p></section>
      <form id="filters" class="filters">
        <input name="q" placeholder="Restaurant or dish" value="${esc(f.q)}" aria-label="Search">
        <input name="cuisine" placeholder="Cuisine" value="${esc(f.cuisine)}" aria-label="Cuisine">
        <input name="location" placeholder="Location" value="${esc(f.location)}" aria-label="Location">
        <select name="minRating" aria-label="Minimum rating">${opts([[0, 'Any rating'], [3, '3+ stars'], [4, '4+ stars'], [4.5, '4.5+ stars']], f.minRating)}</select>
       <select name="priceLevel" aria-label="Price category">
    ${opts([
        ['', 'All prices'],
        ['1', 'Budget'],
        ['2', 'Mid-range'],
        ['3', 'Fine dining']
    ], f.priceLevel)}
</select>
        <select name="sort" aria-label="Sort">${opts([['rating', 'Top rated'], ['name', 'Name A–Z'], ['price', 'Lowest price']], f.sort)}</select>
      </form>
      <div id="list" class="grid"></div>`);
    loadList();
  }
  function loadList() {
    const f = vals('#filters');
    sessionStorage.setItem('fa_filters', JSON.stringify(f));
    api('GET', '/api/restaurants?' + $.param(f)).done((rs) =>
      $('#list').html(rs.length ? rs.map(card).join('') : '<p class="empty" style="grid-column:1/-1">No restaurants match. Try loosening a filter.</p>')).fail(fail);
  }
  let timer;
  $(document).on('input change', '#filters', () => { clearTimeout(timer); timer = setTimeout(loadList, 250); });


  function detail(id) {
    api('GET', '/api/restaurants/' + id).done((r) => {
      const u = S.user;
      const isOwner = u && u.role === 'owner' && r.owner_id === u.id;
      const mine = u && r.reviews.find((v) => v.user_id === u.id);
      $('#app').html(`
        <section class="panel">
          <div class="row"><h1>${esc(r.name)}</h1>${isOwner ? `<a class="btn" href="#/owner/${r.id}">Edit restaurant</a>` : ''}</div>
          <div class="meta">${esc(r.cuisine)} · ${esc(r.location)} · <span class="price">${priceLevel(r.price_level)}</span> · Run by ${esc(r.owner_name)}</div>
          <div><span class="stars">${stars(r.avg_rating)}</span> <span class="meta">${r.review_count ? r.avg_rating + ' from ' + r.review_count + ' review(s)' : 'No reviews yet'}</span></div>
          <p>${esc(r.description)}</p>
        </section>
        <section class="panel"><h2>Menu</h2>
          ${r.dishes.length ? r.dishes.map((d) => `<div class="item row"><div><strong>${esc(d.name)}</strong>
          <div class="meta">${esc(d.description)}</div>
          <div class="meta">
           ${d.calories != null ? `Calories: ${d.calories} kcal · ` : ''}
           ${d.protein != null ? `Protein: ${d.protein} g · ` : ''}
            ${d.carbohydrates != null ? `Carbohydrates: ${d.carbohydrates} g · ` : ''}
             ${d.fat != null ? `Fat: ${d.fat} g` : ''}
             </div></div>
             <div class="meta">
             <strong>Allergens:</strong>
              ${getAllergens(d.allergens).length
              ? getAllergens(d.allergens).map(esc).join(', ')
             : 'Not specified'}
             </div>
            <div class="actions"><span class="price">${pounds(d.price)}</span>
            ${isOwner ? `<button class="small ghost edit-dish"
            data-id="${d.id}"
            data-name="${esc(d.name)}"
            data-desc="${esc(d.description)}"
            data-price="${d.price}"
            data-calories="${d.calories ?? ''}"
            data-protein="${d.protein ?? ''}"
            data-carbohydrates="${d.carbohydrates ?? ''}"
            data-fat="${d.fat ?? ''}"
            data-allergens="${esc(JSON.stringify(getAllergens(d.allergens)))}"
            >Edit</button><button class="small danger del-dish" data-id="${d.id}">Delete</button>` : ''}</div></div>`).join('')
            
            : '<p class="empty">This restaurant has not added dishes yet.</p>'}
            ${isOwner ? `<form id="dishForm" data-rid="${r.id}"><h3>Add or edit a dish</h3><input type="hidden" name="id">
            <label>Name</label><input name="name" required maxlength="100">
            <label>Description</label><input name="description" maxlength="300">
            <label>Price (£)</label>
            <input name="price" type="number" step="0.01" min="0" required>
            <h3>Nutritional information (optional)</h3>

            <label>Calories (kcal)</label>
            <input name="calories" type="number" min="0" step="1">

            <label>Protein (g)</label>
            <input name="protein" type="number" min="0" step="0.01">

            <label>Carbohydrates (g)</label>
           <input name="carbohydrates" type="number" min="0" step="0.01">

           <label>Fat (g)</label>
           <input name="fat" type="number" min="0" step="0.01">
           <h3 style="margin-top: 25px;">Allergen information</h3>
           <p class="meta">Select all allergens present in this dish.</p>

     <div class="allergen-options">
    <label><input type="checkbox" name="allergens" value="Cereals containing gluten"> Cereals containing gluten</label>
    <label><input type="checkbox" name="allergens" value="Crustaceans"> Crustaceans</label>
    <label><input type="checkbox" name="allergens" value="Eggs"> Eggs</label>
    <label><input type="checkbox" name="allergens" value="Fish"> Fish</label>
    <label><input type="checkbox" name="allergens" value="Peanuts"> Peanuts</label>
    <label><input type="checkbox" name="allergens" value="Soybeans"> Soybeans</label>
    <label><input type="checkbox" name="allergens" value="Milk"> Milk</label>
    <label><input type="checkbox" name="allergens" value="Nuts"> Nuts</label>
    <label><input type="checkbox" name="allergens" value="Celery"> Celery</label>
    <label><input type="checkbox" name="allergens" value="Mustard"> Mustard</label>
    <label><input type="checkbox" name="allergens" value="Sesame"> Sesame</label>
    <label><input type="checkbox" name="allergens" value="Sulphur dioxide and sulphites"> Sulphur dioxide and sulphites</label>
    <label><input type="checkbox" name="allergens" value="Lupin"> Lupin</label>
    <label><input type="checkbox" name="allergens" value="Molluscs"> Molluscs</label>
      </div>
            <p><button>Save dish</button></p></form>` : ''}
        </section>
        <section class="panel"><h2>Reviews</h2>
          ${u && u.role === 'customer' ? `<form id="reviewForm" data-rid="${r.id}" data-review="${mine ? mine.id : ''}">
            <h3>${mine ? 'Edit your review' : 'Write a review'}</h3>
            <label>Rating</label><select name="rating">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${mine && mine.rating === n ? 'selected' : ''}>${n} – ${stars(n)}</option>`).join('')}</select>
            <label>Comment</label><textarea name="comment" maxlength="1000">${mine ? esc(mine.comment) : ''}</textarea>
            <p><button>${mine ? 'Save changes' : 'Post review'}</button></p></form>` : ''}
          ${!u ? '<p class="meta"><a href="#/login">Log in</a> as a customer to write a review.</p>' : ''}
          ${r.reviews.length ? r.reviews.map((v) => `<div class="item"><span class="stars">${stars(v.rating)}</span> <strong>${esc(v.author)}</strong> <span class="meta">${date(v.created_at)}</span><div>${esc(v.comment)}</div></div>`).join('') : '<p class="empty">No reviews yet. Be the first.</p>'}
        </section>`);
    }).fail(() => $('#app').html('<p class="empty">Restaurant not found. <a href="#/">Back to browse</a></p>'));
  }

$(document).on('submit', '#dishForm', function (e) {
    e.preventDefault();

    const v = vals(this);
    const rid = $(this).data('rid');

   const data = {
    name: v.name,
    description: v.description,
    price: v.price,
    calories: v.calories,
    protein: v.protein,
    carbohydrates: v.carbohydrates,
    fat: v.fat,
    allergens: $('#dishForm input[name="allergens"]:checked')
        .map(function () {
            return this.value;
        }).get()
};

    api(
        v.id ? 'PUT' : 'POST',
        v.id ? '/api/dishes/' + v.id : `/api/restaurants/${rid}/dishes`,
        data
    )
        .done(() => {
            toast('Dish saved.');
            detail(rid);
        })
        .fail(fail);
});

$(document).on('click', '.edit-dish', function () {
    const d = $(this).data();
    const f = $('#dishForm');
    const selectedAllergens = getAllergens(d.allergens);

    f.find('input[name="allergens"]').prop('checked', false);

      selectedAllergens.forEach((allergen) => {
    f.find('input[name="allergens"]').filter(function () {
        return this.value === allergen;
    }).prop('checked', true);
});

    f.find('[name=id]').val(d.id);
    f.find('[name=name]').val(d.name);
    f.find('[name=description]').val(d.desc);
    f.find('[name=price]').val(d.price);

    f.find('[name=calories]').val(d.calories ?? '');
    f.find('[name=protein]').val(d.protein ?? '');
    f.find('[name=carbohydrates]').val(d.carbohydrates ?? '');
    f.find('[name=fat]').val(d.fat ?? '');

    f.find('[name=name]').focus();
});

  $(document).on('click', '.del-dish', function () {
    if (!confirm('Delete this dish?')) return;
    const rid = $('#dishForm').data('rid');
    api('DELETE', '/api/dishes/' + $(this).data('id')).done(() => { toast('Dish deleted.'); detail(rid); }).fail(fail);
  });

 
  function authForm(kind) {
    const reg = kind === 'register';
    $('#app').html(`<form id="authForm" class="panel narrow" data-kind="${kind}">
      <h2>${reg ? 'Create your account' : 'Log in'}</h2>
      ${reg ? '<label>Name</label><input name="name" required minlength="2" maxlength="80">' : ''}
      <label>Email</label><input name="email" type="email" required>
      <label>Password</label><input name="password" type="password" required ${reg ? 'minlength="8"' : ''}>
     ${reg ? '<label>I am a</label><select name="role"><option value="customer">Customer</option><option value="owner">Owner</option></select>' : ''}
      <p><button>${reg ? 'Sign up' : 'Log in'}</button></p>
      <p class="meta">${reg ? 'Already have an account? <a href="#/login">Log in</a>' : 'New here? <a href="#/register">Create an account</a>'}</p></form>`);
  }
  $(document).on('submit', '#authForm', function (e) {
    e.preventDefault();
    const kind = $(this).data('kind'), v = vals(this);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) return toast('Enter a valid email address.', true);
    if (kind === 'register' && v.password.length < 8) return toast('Password must be at least 8 characters.', true);
    api('POST', '/api/' + kind, v).done((res) => {
      setAuth(res.token, res.user); toast('Welcome, ' + res.user.name + '.');
      location.hash = res.user.role === 'owner' ? '#/owner' : res.user.role === 'admin' ? '#/admin' : '#/';
    }).fail(fail);
  });
  $(document).on('click', '#logout', () => {
    api('POST', '/api/logout').always(() => { setAuth(null, null); toast('You are logged out.'); location.hash = '#/'; route(); });
  });


  function profile() {
    const u = S.user;
    $('#app').html(`<form id="profileForm" class="panel narrow"><h2>Your profile</h2>
      <p class="meta">Account type: <span class="tag">${esc(u.role)}</span></p>
      <label>Name</label><input name="name" value="${esc(u.name)}" required minlength="2">
      <label>Email</label><input name="email" type="email" value="${esc(u.email)}" required>
      <label>New password (leave blank to keep current)</label><input name="password" type="password" minlength="8">
      <p><button>Save profile</button></p></form>`);
  }
  $(document).on('submit', '#profileForm', function (e) {
    e.preventDefault();
    api('PUT', '/api/me', vals(this)).done((res) => { setAuth(S.token, res.user); nav(); toast('Profile saved.'); }).fail(fail);
  });

 
  function myReviews() {
    api('GET', '/api/my/reviews').done((rs) => $('#app').html(`<section class="panel"><h2>My reviews</h2>
      ${rs.length ? rs.map((v) => `<div class="item row"><div><a href="#/r/${v.restaurant_id}"><strong>${esc(v.restaurant)}</strong></a>
        <div><span class="stars">${stars(v.rating)}</span> <span class="meta">${date(v.created_at)}</span></div><div>${esc(v.comment)}</div></div>
        <div class="actions"><a class="btn small ghost" href="#/r/${v.restaurant_id}">Edit</a><button class="small danger del-review" data-id="${v.id}">Delete</button></div></div>`).join('')
        : '<p class="empty">You have not reviewed anything yet. <a href="#/">Find a restaurant</a></p>'}</section>`)).fail(fail);
  }
  $(document).on('click', '.del-review', function () {
    if (!confirm('Delete this review?')) return;
    api('DELETE', '/api/reviews/' + $(this).data('id')).done(() => { toast('Review deleted.'); route(); }).fail(fail);
  });

  
  function owner(editId) {
    api('GET', '/api/my/restaurants').done((rs) => {
      const e = editId && rs.find((r) => String(r.id) === String(editId));
      $('#app').html(`<section class="panel"><h2>My restaurants</h2>
        ${rs.length ? rs.map((r) => `<div class="item row"><div><a href="#/r/${r.id}"><strong>${esc(r.name)}</strong></a>
          <div class="meta">${esc(r.cuisine)} · ${esc(r.location)} · ${priceLevel(r.price_level)} · <span class="stars">${stars(r.avg_rating)}</span> ${r.review_count} review(s)</div></div>
          <div class="actions"><a class="btn small ghost" href="#/r/${r.id}">Menu &amp; reviews</a><a class="btn small" href="#/owner/${r.id}">Edit</a><button class="small danger del-rest" data-id="${r.id}">Delete</button></div></div>`).join('')
          : '<p class="empty">You have not added a restaurant yet. Use the form below.</p>'}</section>
        <form id="restForm" class="panel" data-id="${e ? e.id : ''}"><h2>${e ? 'Edit ' + esc(e.name) : 'Add a restaurant'}</h2>
          <label>Name</label><input name="name" required maxlength="100" value="${e ? esc(e.name) : ''}">
          <label>Cuisine</label><input name="cuisine" required maxlength="60" value="${e ? esc(e.cuisine) : ''}">
          <label>Location</label><input name="location" required maxlength="100" value="${e ? esc(e.location) : ''}">
          <p class="meta">
  Restaurant category is automatically calculated from the average price of your menu dishes.
</p>
          <label>Description</label><textarea name="description" maxlength="2000">${e ? esc(e.description) : ''}</textarea>
          <p><button>${e ? 'Save changes' : 'Add restaurant'}</button> ${e ? '<a class="btn ghost" href="#/owner" style="background:none;color:var(--leaf)">Cancel</a>' : ''}</p></form>`);
    }).fail(fail);
  }
  $(document).on('submit', '#restForm', function (e) {
    e.preventDefault();
    const id = $(this).data('id'), v = vals(this);
    api(id ? 'PUT' : 'POST', id ? '/api/restaurants/' + id : '/api/restaurants', v)
      .done(() => { toast(id ? 'Restaurant updated.' : 'Restaurant added.'); location.hash = '#/owner'; route(); }).fail(fail);
  });
  $(document).on('click', '.del-rest', function () {
    if (!confirm('Delete this restaurant, its menu and its reviews?')) return;
    api('DELETE', '/api/restaurants/' + $(this).data('id')).done(() => { toast('Restaurant deleted.'); route(); }).fail(fail);
  });

 
  function admin() {
    $.when(api('GET', '/api/admin/users'), api('GET', '/api/restaurants?maxPrice=3&sort=name'), api('GET', '/api/admin/reviews')).done((u, r, v) => {
      u = u[0]; r = r[0]; v = v[0];
      $('#app').html(`<section class="panel"><h2>Users</h2><table><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr>
        ${u.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.email)}</td><td><span class="tag">${x.role}</span></td>
          <td>${x.blocked ? '<span class="tag red">Blocked</span>' : 'Active'}</td>
          <td>${x.role === 'admin' ? '' : `<div class="actions"><button class="small ghost block-user" data-id="${x.id}" data-blocked="${x.blocked ? 0 : 1}">${x.blocked ? 'Unblock' : 'Block'}</button><button class="small danger del-user" data-id="${x.id}">Delete</button></div>`}</td></tr>`).join('')}</table></section>
        <section class="panel"><h2>Restaurants</h2>${r.map((x) => `<div class="item row"><div><a href="#/r/${x.id}"><strong>${esc(x.name)}</strong></a> <span class="meta">${esc(x.cuisine)} · ${esc(x.location)}</span></div>
          <button class="small danger del-rest" data-id="${x.id}">Delete</button></div>`).join('') || '<p class="empty">No restaurants.</p>'}</section>
        <section class="panel"><h2>Recent reviews</h2>${v.map((x) => `<div class="item row"><div><strong>${esc(x.author)}</strong> on <a href="#/r/${x.restaurant_id}">${esc(x.restaurant)}</a>
          <span class="stars">${stars(x.rating)}</span><div>${esc(x.comment)}</div></div><button class="small danger del-review" data-id="${x.id}">Remove</button></div>`).join('') || '<p class="empty">No reviews to moderate.</p>'}</section>`);
    }).fail(fail);
  }
  $(document).on('click', '.block-user', function () {
    api('PATCH', '/api/admin/users/' + $(this).data('id'), { blocked: !!$(this).data('blocked') }).done(() => { toast('User updated.'); admin(); }).fail(fail);
  });
  $(document).on('click', '.del-user', function () {
    if (!confirm('Delete this user and everything they created?')) return;
    api('DELETE', '/api/admin/users/' + $(this).data('id')).done(() => { toast('User deleted.'); admin(); }).fail(fail);
  });

  route();
});
