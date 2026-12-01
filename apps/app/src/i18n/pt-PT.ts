export const ptPT = {
  app: {
    name: 'Prato',
    shortName: 'Prato',
    tagline: 'As refeições da semana, sem complicações.',
    description:
      'Planeia as refeições da semana, junta as compras numa só lista e aprende com o que comeste.',
  },
  pwa: {
    updateAvailable: 'Há uma nova versão do Prato.',
    update: 'Atualizar',
    later: 'Agora não',
  },
  nav: {
    label: 'Navegação principal',
    today: 'Hoje',
    week: 'Semana',
    shopping: 'Compras',
    me: 'Eu',
  },
  shell: { skipToContent: 'Saltar para o conteúdo', pageTitle: '{page} · Prato' },
  states: {
    loading: 'A carregar…',
    offline: 'Sem ligação à internet. Algumas informações podem não estar atualizadas.',
    error: {
      title: 'Algo correu mal',
      body: 'Não foi possível mostrar este ecrã. Tenta outra vez.',
      retry: 'Tentar outra vez',
    },
  },
  auth: {
    signIn: {
      title: 'Entrar',
      submit: 'Entrar',
      pending: 'A entrar…',
      forgot: 'Esqueceste-te da palavra-passe? Fala com quem gere o Prato.',
      noAccount: 'Ainda não tens conta?',
    },
    signUp: {
      title: 'Criar conta',
      submit: 'Criar conta',
      pending: 'A criar conta…',
      haveAccount: 'Já tens conta?',
    },
    fields: {
      name: 'Nome',
      email: 'Email',
      password: 'Palavra-passe',
      passwordHint: 'Pelo menos {min} caracteres.',
      errors: {
        nameRequired: 'Escreve o teu nome.',
        nameTooLong: 'O nome pode ter até {max} caracteres.',
        nameInvalid: 'O nome tem caracteres que não são permitidos.',
        passwordTooShort: 'A palavra-passe precisa de pelo menos {min} caracteres.',
        passwordTooLong: 'A palavra-passe pode ter até {max} caracteres.',
        emailRequired: 'Escreve o teu email.',
        emailInvalid: 'Escreve um email válido.',
        passwordRequired: 'Escreve a tua palavra-passe.',
      },
    },
    password: { show: 'Mostrar palavra-passe' },
    errors: {
      invalidCredentials: 'Email ou palavra-passe incorretos.',
      rateLimited: 'Demasiadas tentativas. Espera um minuto e tenta outra vez.',
      forbidden: 'Não foi possível confirmar o pedido. Recarrega a página e tenta outra vez.',
      unavailable: 'Não é possível entrar neste momento. Tenta mais tarde.',
      offline: 'Sem ligação à internet. Liga-te e tenta outra vez.',
      generic: 'Algo correu mal. Tenta outra vez.',
      signUpUnavailable: 'Não foi possível criar conta com estes dados. Se já tens conta, entra.',
      signUpRateLimited: 'Demasiadas tentativas. Espera um pouco e tenta outra vez.',
    },
  },
  notFound: {
    title: 'Página não encontrada',
    body: 'Este endereço não existe ou já não está disponível.',
    back: 'Voltar a Hoje',
  },
  screens: {
    today: {
      emptyTitle: 'Ainda não há nada para hoje',
      emptyBody: 'Esta secção ainda não tem conteúdo.',
    },
    week: {
      emptyTitle: 'Ainda não há semana planeada',
      emptyBody: 'Esta secção ainda não tem conteúdo.',
    },
    shopping: {
      emptyTitle: 'A lista de compras está vazia',
      emptyBody: 'Esta secção ainda não tem conteúdo.',
    },
    me: {
      account: {
        title: 'Conta',
        signedInAs: 'Sessão iniciada como {name}',
        signOut: 'Terminar sessão',
        signingOut: 'A terminar sessão…',
        signOutFailed: 'Não foi possível terminar a sessão. Tenta outra vez.',
      },
    },
  },
} as const;
