import { flushBackgroundTasks, trackBackgroundTask } from '../../utils/backgroundTasks';
import { domainEvents } from '../../api/domain/events/DomainEvents';
import { SocketService } from '../../api/services/SocketService';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
};

const isSettled = async (promise: Promise<unknown>) => {
  let settled = false;
  promise.then(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  return settled;
};

describe('tarefas em segundo plano', () => {
  afterEach(() => domainEvents.removeAllListeners('teste'));

  it('flush espera as tarefas pendentes, inclusive as criadas durante a espera', async () => {
    const first = deferred();
    const second = deferred();
    trackBackgroundTask(first.promise.then(() => void trackBackgroundTask(second.promise)));

    const flush = flushBackgroundTasks();
    expect(await isSettled(flush)).toBe(false);

    first.resolve();
    expect(await isSettled(flush)).toBe(false);

    second.resolve();
    expect(await isSettled(flush)).toBe(true);
  });

  it('uma tarefa que falha não derruba o flush', async () => {
    trackBackgroundTask(Promise.reject(new Error('falhou')));

    await expect(flushBackgroundTasks()).resolves.toBeUndefined();
  });

  it('rastreia os handlers assíncronos de eventos de domínio', async () => {
    const work = deferred();
    domainEvents.on('teste', async () => work.promise);

    domainEvents.dispatch('teste', {});
    const flush = flushBackgroundTasks();
    expect(await isSettled(flush)).toBe(false);

    work.resolve();
    expect(await isSettled(flush)).toBe(true);
  });

  it('sem Socket.io iniciado as emissões não fazem nada nem falham', () => {
    const socket = SocketService.getInstance();

    expect(() => {
      socket.emitToUser('u', 'e', {});
      socket.emitToAdmins('e', {});
      socket.emitToOrder('o', 'e', {});
      socket.broadcast('e', {});
    }).not.toThrow();
  });
});
