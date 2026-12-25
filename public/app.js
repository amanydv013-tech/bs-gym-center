const fees = { monthly: 500, quarterly: 1300, halfyearly: 2400, yearly: 4500 };
const planLabels = { monthly: 'Monthly', quarterly: '3 Months', halfyearly: '6 Months', yearly: 'Yearly' };
const $ = selector => document.querySelector(selector);
const homeView = $('#homeView');
const registrationSection = $('.form-section');
const ownerView = $('#ownerView');
const successView = $('#successView');
let members = [];

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }
  });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
  return data;
}

function showOwner() {
  const visible = ownerView.classList.contains('hidden');
  ownerView.classList.toggle('hidden', !visible);
  homeView.classList.toggle('hidden', visible);
  registrationSection.classList.toggle('hidden', visible);
  successView.classList.add('hidden');
  $('#ownerToggle').textContent = visible ? 'Member registration' : 'Owner login';
  if (visible) $('#loginForm input[name="password"]').focus();
  else window.scrollTo({ top: 0, behavior: 'smooth' });
}

function formatDate(value) {
  return value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
}

function membershipStatus(member) {
  if (member.status === 'pending') return { label: 'Pending', className: 'pending' };
  if (member.nextDue && new Date(member.nextDue) < new Date()) return { label: 'Overdue', className: 'overdue' };
  return { label: 'Active', className: 'active' };
}

function updateStats() {
  const now = new Date();
  const collected = members.filter(member => {
    if (!member.paid) return false;
    const paid = new Date(member.paid);
    return paid.getMonth() === now.getMonth() && paid.getFullYear() === now.getFullYear();
  }).reduce((sum, member) => sum + member.fee, 0);
  $('#totalCount').textContent = members.length;
  $('#pendingCount').textContent = members.filter(member => member.status === 'pending').length;
  $('#activeCount').textContent = members.filter(member => member.status === 'active').length;
  $('#collectedCount').textContent = `₹${collected.toLocaleString('en-IN')}`;
}

function appendCell(row, value, className) {
  const cell = document.createElement('td');
  if (className) cell.className = className;
  if (value instanceof Node) cell.append(value);
  else cell.textContent = value;
  row.append(cell);
  return cell;
}

function renderMembers() {
  const query = $('#search').value.trim().toLowerCase();
  const filtered = members.filter(member => member.name.toLowerCase().includes(query) || member.phone.includes(query));
  const rows = $('#memberRows');
  rows.replaceChildren();
  filtered.forEach(member => {
    const row = document.createElement('tr');
    const name = document.createElement('span');
    name.className = 'member-name';
    name.textContent = member.name;
    const id = document.createElement('span');
    id.className = 'subtext';
    id.textContent = `BS-${member.id}`;
    name.append(id);
    appendCell(row, name);
    appendCell(row, member.phone);
    appendCell(row, planLabels[member.plan]);
    appendCell(row, `₹${member.fee}`);
    appendCell(row, formatDate(member.joined));
    const status = membershipStatus(member);
    const badge = document.createElement('span');
    badge.className = `badge ${status.className}`;
    badge.textContent = status.label;
    appendCell(row, badge);
    const actions = document.createElement('td');
    const paid = document.createElement('button');
    paid.type = 'button';
    paid.className = 'table-action';
    paid.textContent = member.status === 'pending' ? 'Confirm payment' : 'Extend plan';
    paid.addEventListener('click', () => confirmPayment(member.id));
    actions.append(paid, document.createTextNode(' '));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'table-action delete';
    remove.textContent = 'Delete';
    remove.addEventListener('click', () => deleteMember(member.id, member.name));
    actions.append(remove);
    row.append(actions);
    rows.append(row);
  });
  $('#emptyState').classList.toggle('hidden', filtered.length > 0);
  updateStats();
}

async function loadMembers() {
  $('#dashboardError').textContent = '';
  try {
    const data = await api('/api/owner/members');
    members = data.members;
    $('#loginForm').classList.add('hidden');
    $('#dashboard').classList.remove('hidden');
    $('#ownerHeading').textContent = 'Owner dashboard';
    $('#ownerSubheading').textContent = 'Review registrations and manage membership payments.';
    renderMembers();
  } catch (error) {
    if (error.message === 'Owner login required.') {
      $('#loginForm').classList.remove('hidden');
      $('#dashboard').classList.add('hidden');
      return;
    }
    $('#dashboardError').textContent = error.message;
  }
}

async function confirmPayment(id) {
  try {
    await api(`/api/owner/members/${id}/paid`, { method: 'POST' });
    await loadMembers();
  } catch (error) {
    $('#dashboardError').textContent = error.message;
  }
}

async function deleteMember(id, name) {
  if (!window.confirm(`Permanently delete ${name}'s registration?`)) return;
  try {
    await api(`/api/owner/members/${id}/delete`, { method: 'DELETE' });
    await loadMembers();
  } catch (error) {
    $('#dashboardError').textContent = error.message;
  }
}

$('#plan').addEventListener('change', event => { $('#fee').value = fees[event.target.value]; });
$('#ownerToggle').addEventListener('click', showOwner);
$('#search').addEventListener('input', renderMembers);
$('#loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  $('#loginError').textContent = '';
  const button = event.currentTarget.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/owner/login', {
      method: 'POST',
      body: JSON.stringify({ password: new FormData(event.currentTarget).get('password') })
    });
    event.currentTarget.reset();
    await loadMembers();
  } catch (error) {
    $('#loginError').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$('#logoutButton').addEventListener('click', async () => {
  try {
    await api('/api/owner/logout', { method: 'POST' });
    members = [];
    $('#dashboard').classList.add('hidden');
    $('#loginForm').classList.remove('hidden');
    $('#ownerHeading').textContent = 'Owner login';
    $('#ownerSubheading').textContent = 'Sign in to view and manage member registrations.';
    showOwner();
  } catch (error) {
    $('#dashboardError').textContent = error.message;
  }
});

$('#exportButton').addEventListener('click', () => {
  const columns = ['Member ID', 'Name', 'Mobile', 'Age', 'Gender', 'Address', 'Plan', 'Fee', 'Status', 'Joined', 'Last paid', 'Next due'];
  const values = members.map(member => [
    `BS-${member.id}`, member.name, member.phone, member.age, member.gender, member.address,
    planLabels[member.plan], member.fee, member.status, member.joined, member.paid || '', member.nextDue || ''
  ]);
  const csv = [columns, ...values].map(row => row.map(value => {
    const text = String(value ?? '');
    const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
    return `"${safeText.replaceAll('"', '""')}"`;
  }).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = `bs-gym-members-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
});

$('#registrationForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  $('#registrationError').textContent = '';
  button.disabled = true;
  try {
    const values = Object.fromEntries(new FormData(form));
    const data = await api('/api/register', {
      method: 'POST',
      body: JSON.stringify({
        ...values,
        age: Number(values.age),
        fee: Number(values.fee)
      })
    });
    $('#successMessage').textContent = `Thank you, ${data.member.name}. Your registration (BS-${data.member.id}) has been sent to the gym owner for review. Please pay at the gym counter to activate your membership.`;
    homeView.classList.add('hidden');
    registrationSection.classList.add('hidden');
    ownerView.classList.add('hidden');
    successView.classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (error) {
    $('#registrationError').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$('#newRegistration').addEventListener('click', () => {
  $('#registrationForm').reset();
  $('#fee').value = fees.monthly;
  successView.classList.add('hidden');
  homeView.classList.remove('hidden');
  registrationSection.classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

loadMembers();
