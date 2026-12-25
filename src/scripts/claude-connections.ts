import {post,busy} from './auth-request';
document.querySelectorAll<HTMLButtonElement>('[data-remove-connection]').forEach(button=>button.addEventListener('click',()=>{
 if(!confirm('Remove this connection? Claude loses access at once and must be connected again to return.'))return;
 void busy(button,async()=>{await post('/api/owner/claude-connections',{action:'remove',id:button.dataset.removeConnection});location.reload();},'claude-result');
}));
